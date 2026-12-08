"""Real speech recognition with faster-whisper and the canonical result schema (version 1)."""
from __future__ import annotations

import json
import os
import time
import unicodedata
from dataclasses import dataclass
from pathlib import Path

MODELS = {
    "base": ("Systran/faster-whisper-base", "ebe41f70d5b6dfa9166e2c581c45c9c0cfc57b66"),
    "tiny": ("Systran/faster-whisper-tiny", "d90ca5fe260221311c53c58e660288d3deb8d356"),
}


@dataclass
class LoadedModel:
    name: str
    repo: str
    revision: str
    model: object
    compute_type: str


def load_model(name: str) -> LoadedModel:
    from faster_whisper import WhisperModel
    from huggingface_hub import snapshot_download

    repo, revision = MODELS[name]
    path = snapshot_download(repo, revision=revision, allow_patterns=["config.json", "model.bin", "tokenizer.json", "vocabulary.txt"])
    compute = os.environ.get("ASR_COMPUTE_TYPE", "int8")
    threads = int(os.environ.get("ASR_THREADS", "2"))
    model = WhisperModel(path, device=os.environ.get("ASR_DEVICE", "cpu"), compute_type=compute, cpu_threads=threads)
    return LoadedModel(name, repo, revision, model, compute)


def _clean(text: str) -> str:
    text = unicodedata.normalize("NFC", text)
    return "".join(ch for ch in text if ch == "\n" or unicodedata.category(ch)[0] != "C").strip()


def read_wav16k(clip: Path):
    """Clips are 16 kHz mono s16 WAV written by media.py; decode without FFmpeg."""
    import wave

    import numpy as np

    with wave.open(str(clip), "rb") as w:
        if w.getframerate() != 16_000 or w.getnchannels() != 1 or w.getsampwidth() != 2:
            raise ValueError("clip must be 16 kHz mono 16-bit PCM")
        pcm = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2")
    return pcm.astype(np.float32) / 32768.0


def transcribe(lm: LoadedModel, clip: Path, language: str | None) -> dict:
    audio = read_wav16k(clip)
    started = time.time()
    t0 = time.perf_counter()
    segments, info = lm.model.transcribe(
        audio, language=language, word_timestamps=True, vad_filter=False, beam_size=5, condition_on_previous_text=False
    )
    words, cues = [], []
    for seg in segments:
        text = _clean(seg.text)
        if text:
            cues.append({"startMs": int(round(seg.start * 1000)), "endMs": int(round(seg.end * 1000)), "text": text})
        for w in seg.words or []:
            wt = _clean(w.word)
            if not wt:
                continue
            words.append({
                "startMs": int(round(w.start * 1000)),
                "endMs": max(int(round(w.end * 1000)), int(round(w.start * 1000)) + 1),
                "text": wt,
                "confidence": round(float(w.probability), 4),
            })
    inference_ms = int((time.perf_counter() - t0) * 1000)
    return {
        "language": info.language,
        "durationMs": int(round(info.duration * 1000)),
        "words": words,
        "cues": cues,
        "model": {"id": lm.repo, "revision": lm.revision, "computeType": lm.compute_type},
        "workerTimings": {"startedAt": int(started * 1000), "finishedAt": int(time.time() * 1000), "inferenceMs": inference_ms},
    }


def canonical_bytes(obj: dict) -> bytes:
    """Deterministic JSON: sorted keys, no whitespace, UTF-8. Mirrors canonicalJson in packages/shared."""
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")
