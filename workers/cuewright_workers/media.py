"""Media verification and segmentation.

Decodes an uploaded file with PyAV (FFmpeg libraries, fixed arguments, local path only, no protocols),
normalises to 16 kHz mono signed 16-bit PCM, detects speech with Silero VAD (bundled with
faster-whisper), cuts contiguous core intervals near silences, writes one WAV clip per segment with
context padding, and computes waveform peaks. Output is a JSON manifest on stdout.

Usage: python -m cuewright_workers.media <input_path> <output_dir> [--track N]
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
import wave
from dataclasses import asdict, dataclass
from pathlib import Path

import av
import numpy as np

SAMPLE_RATE = 16_000
TARGET_S, MIN_S, MAX_S, WINDOW_S = 20.0, 8.0, 30.0, 5.0
MIN_SILENCE_MS = 300
CONTEXT_MS = 750
MAX_DURATION_S = 120 * 60
MIN_DURATION_S = 1.0
MAX_SEGMENTS = 512
PEAK_WINDOW_MS = 100


class MediaError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


@dataclass
class Segment:
    index: int
    core_start: int
    core_end: int
    context_start: int
    context_end: int
    clip_file: str
    clip_sha256: str
    speech_ms: int


def decode(path: Path, track: int | None) -> tuple[np.ndarray, dict]:
    try:
        container = av.open(str(path), mode="r", options={"protocol_whitelist": "file"})
    except Exception as e:  # noqa: BLE001 - surface a stable code, never the raw decoder text to users
        raise MediaError("UNREADABLE", "We couldn't read an audio track from this file.") from e
    with container:
        audio_streams = list(container.streams.audio)
        if not audio_streams:
            raise MediaError("NO_AUDIO", "We couldn't read an audio track from this file.")
        stream = audio_streams[track or 0] if (track or 0) < len(audio_streams) else None
        if stream is None:
            raise MediaError("BAD_TRACK", "The selected audio track does not exist.")
        info = {
            "container": container.format.name,
            "codec": stream.codec_context.name,
            "source_sample_rate": stream.codec_context.sample_rate,
            "channels": stream.codec_context.channels,
            "audio_tracks": len(audio_streams),
            "start_offset_ms": int((stream.start_time or 0) * float(stream.time_base or 0) * 1000),
        }
        resampler = av.AudioResampler(format="s16", layout="mono", rate=SAMPLE_RATE)
        chunks: list[np.ndarray] = []
        total = 0
        limit = int(MAX_DURATION_S * SAMPLE_RATE)
        for frame in container.decode(stream):
            for out in resampler.resample(frame):
                arr = out.to_ndarray().reshape(-1)
                chunks.append(arr)
                total += arr.shape[0]
                if total > limit:
                    raise MediaError("TOO_LONG", "This recording is longer than 120 minutes.")
        for out in resampler.resample(None):
            chunks.append(out.to_ndarray().reshape(-1))
    pcm = np.concatenate(chunks).astype(np.int16) if chunks else np.zeros(0, dtype=np.int16)
    if pcm.shape[0] < MIN_DURATION_S * SAMPLE_RATE:
        raise MediaError("TOO_SHORT", "This recording is shorter than one second.")
    return pcm, info


def speech_intervals(pcm: np.ndarray) -> list[tuple[int, int]]:
    from faster_whisper.vad import VadOptions, get_speech_timestamps

    audio = pcm.astype(np.float32) / 32768.0
    ts = get_speech_timestamps(audio, VadOptions(min_silence_duration_ms=MIN_SILENCE_MS, speech_pad_ms=0))
    return [(int(t["start"]), int(t["end"])) for t in ts]


def plan_cuts(n: int, speech: list[tuple[int, int]]) -> list[tuple[int, int]]:
    """Contiguous [start, end) core intervals covering every sample exactly once."""
    sr = SAMPLE_RATE
    silences: list[int] = []  # midpoints of gaps >= MIN_SILENCE_MS
    prev_end = 0
    for s, e in speech:
        if s - prev_end >= MIN_SILENCE_MS * sr // 1000:
            silences.append((prev_end + s) // 2)
        prev_end = e
    if n - prev_end >= MIN_SILENCE_MS * sr // 1000:
        silences.append((prev_end + n) // 2)

    cuts: list[tuple[int, int]] = []
    start = 0
    while n - start > MAX_S * sr:
        target = start + int(TARGET_S * sr)
        lo, hi = start + int(MIN_S * sr), start + int(MAX_S * sr)
        near = [c for c in silences if lo <= c <= hi and abs(c - target) <= WINDOW_S * sr]
        legal = [c for c in silences if lo <= c <= hi]
        pool = near or legal
        cut = min(pool, key=lambda c: abs(c - target)) if pool else target
        cuts.append((start, cut))
        start = cut
    if n - start > 0:
        remaining = n - start
        if cuts and remaining < MIN_S * sr and (n - cuts[-1][0]) <= MAX_S * sr:
            cuts[-1] = (cuts[-1][0], n)
        elif remaining > TARGET_S * sr * 1.25 and remaining > 2 * MIN_S * sr:
            # Split a long tail near its middle silence so blocks stay comparable.
            mid = start + remaining // 2
            legal = [c for c in silences if start + MIN_S * sr <= c <= n - MIN_S * sr]
            cut = min(legal, key=lambda c: abs(c - mid)) if legal else mid
            cuts.extend([(start, cut), (cut, n)])
        else:
            cuts.append((start, n))
    if len(cuts) > MAX_SEGMENTS:
        raise MediaError("TOO_MANY_SEGMENTS", "This recording needs more than 512 segments.")
    assert cuts[0][0] == 0 and cuts[-1][1] == n
    assert all(a[1] == b[0] for a, b in zip(cuts, cuts[1:]))
    return cuts


def write_wav(path: Path, pcm: np.ndarray) -> bytes:
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SAMPLE_RATE)
        w.writeframes(pcm.astype("<i2").tobytes())
    return path.read_bytes()


def peaks(pcm: np.ndarray) -> list[list[float]]:
    step = SAMPLE_RATE * PEAK_WINDOW_MS // 1000
    out = []
    for i in range(0, pcm.shape[0], step):
        w = pcm[i : i + step].astype(np.float32) / 32768.0
        out.append([round(float(w.min()), 4), round(float(w.max()), 4)])
    return out


def process(src: Path, out_dir: Path, track: int | None = None) -> dict:
    out_dir.mkdir(parents=True, exist_ok=True)
    pcm, info = decode(src, track)
    n = int(pcm.shape[0])
    speech = speech_intervals(pcm)
    if not speech:
        raise MediaError("NO_SPEECH", "No speech was detected in this recording.")
    cuts = plan_cuts(n, speech)
    ctx = CONTEXT_MS * SAMPLE_RATE // 1000
    segments: list[Segment] = []
    for i, (a, b) in enumerate(cuts):
        ca, cb = max(0, a - ctx), min(n, b + ctx)
        clip_name = f"clip-{i:04d}.wav"
        data = write_wav(out_dir / clip_name, pcm[ca:cb])
        speech_ms = sum(max(0, min(e, b) - max(s, a)) for s, e in speech) * 1000 // SAMPLE_RATE
        segments.append(Segment(i, a, b, ca, cb, clip_name, hashlib.sha256(data).hexdigest(), int(speech_ms)))
    full = write_wav(out_dir / "normalized.wav", pcm)
    (out_dir / "waveform.json").write_text(json.dumps({"windowMs": PEAK_WINDOW_MS, "peaks": peaks(pcm)}))
    return {
        "sampleRate": SAMPLE_RATE,
        "samples": n,
        "durationMs": n * 1000 // SAMPLE_RATE,
        "speechMs": sum(e - s for s, e in speech) * 1000 // SAMPLE_RATE,
        "normalizedSha256": hashlib.sha256(full).hexdigest(),
        "info": info,
        "contextMs": CONTEXT_MS,
        "segments": [asdict(s) for s in segments],
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("input")
    ap.add_argument("output_dir")
    ap.add_argument("--track", type=int, default=None)
    args = ap.parse_args()
    try:
        manifest = process(Path(args.input), Path(args.output_dir), args.track)
    except MediaError as e:
        print(json.dumps({"error": {"code": e.code, "message": str(e)}}))
        return 2
    print(json.dumps(manifest))
    return 0


if __name__ == "__main__":
    sys.exit(main())
