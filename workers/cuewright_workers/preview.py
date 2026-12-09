"""Caption preview for the x402 paid-preview product: transcribe at most 15 s of a licensed sample.

Usage: python -m cuewright_workers.preview <normalized.wav> <start_ms> <duration_ms>
Prints one JSON object (asr.transcribe's result schema plus the clip window) on stdout.
The preview is produced before any payment is requested, so a buyer is never charged for a failed run.
"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import wave
from pathlib import Path

from . import asr

MAX_MS = 15_000


def main() -> int:
    src, start_ms, dur_ms = Path(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3])
    if start_ms < 0 or not 1_000 <= dur_ms <= MAX_MS:
        print(json.dumps({"error": "window must be 1-15 s"}))
        return 2
    with wave.open(str(src), "rb") as w:
        if w.getframerate() != 16_000 or w.getnchannels() != 1 or w.getsampwidth() != 2:
            print(json.dumps({"error": "source must be 16 kHz mono 16-bit PCM"}))
            return 2
        total_ms = w.getnframes() * 1000 // 16_000
        if start_ms >= total_ms:
            print(json.dumps({"error": "start is past the end of the recording"}))
            return 2
        end_ms = min(start_ms + dur_ms, total_ms)
        w.setpos(start_ms * 16)
        frames = w.readframes((end_ms - start_ms) * 16)
    with tempfile.TemporaryDirectory() as tmp:
        clip = Path(tmp) / "preview.wav"
        with wave.open(str(clip), "wb") as out:
            out.setnchannels(1)
            out.setsampwidth(2)
            out.setframerate(16_000)
            out.writeframes(frames)
        lm = asr.load_model(os.environ.get("PREVIEW_MODEL", "base"))
        result = asr.transcribe(lm, clip, None)
    result["window"] = {"startMs": start_ms, "endMs": end_ms}
    sys.stdout.write(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
