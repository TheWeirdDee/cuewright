"""Word error rate of Cuewright's worker transcription on LibriSpeech test-clean and test-other.

Uses the workers' own code path (cuewright_workers.asr: same pinned model, revision, compute type, beam size and
decoding options), one utterance per speaker (the first by ID), so every speaker in each subset is represented.

Usage:
  python scripts/quality/librispeech_wer.py <LibriSpeech root containing test-clean/ and test-other/> <out dir>
      [--model base] [--per-speaker 1]

The dataset is CC BY 4.0 (Panayotov et al., 2015, https://www.openslr.org/12). Nothing from it is committed
except utterance IDs, reference text excerpts in the per-utterance table, and the scores.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import platform
import re
import sys
import tempfile
import wave
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "workers"))
from cuewright_workers.asr import load_model, transcribe  # noqa: E402

ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split()
TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split()
HONORIFICS = {"mr": "mister", "mrs": "missus", "dr": "doctor"}


def num_words(n: int) -> str:
    if n < 20:
        return ONES[n]
    if n < 100:
        return TENS[n // 10] + ("" if n % 10 == 0 else " " + ONES[n % 10])
    if n < 1000:
        return ONES[n // 100] + " hundred" + ("" if n % 100 == 0 else " " + num_words(n % 100))
    if n < 10000:
        return num_words(n // 1000) + " thousand" + ("" if n % 1000 == 0 else " " + num_words(n % 1000))
    return str(n)


def strict(text: str) -> list[str]:
    """Lowercase, hyphens to spaces, keep letters, digits and apostrophes. No rewriting of words."""
    t = text.lower().replace("-", " ")
    t = re.sub(r"[^a-z0-9' ]+", " ", t)
    return [w.strip("'") for w in t.split() if w.strip("'")]


def normalized(text: str) -> list[str]:
    """Strict, plus spelled-out honorifics (Mr. -> mister) and integers (12 -> twelve), as LibriSpeech references spell them."""
    out: list[str] = []
    for w in strict(text):
        if w in HONORIFICS:
            out.append(HONORIFICS[w])
        elif w.isdigit():
            out.extend(num_words(int(w)).split())
        else:
            out.append(w)
    return out


def edits(ref: list[str], hyp: list[str]) -> tuple[int, int, int]:
    """Substitutions, deletions, insertions by Levenshtein alignment over words."""
    n, m = len(ref), len(hyp)
    d = [[(0, 0, 0, 0)] * (m + 1) for _ in range(n + 1)]  # (cost, sub, del, ins)
    for i in range(1, n + 1):
        d[i][0] = (i, 0, i, 0)
    for j in range(1, m + 1):
        d[0][j] = (j, 0, 0, j)
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            if ref[i - 1] == hyp[j - 1]:
                d[i][j] = d[i - 1][j - 1]
                continue
            s, dl, ins = d[i - 1][j - 1], d[i - 1][j], d[i][j - 1]
            d[i][j] = min(
                (s[0] + 1, s[1] + 1, s[2], s[3]),
                (dl[0] + 1, dl[1], dl[2] + 1, dl[3]),
                (ins[0] + 1, ins[1], ins[2], ins[3] + 1),
            )
    _, sub, dele, ins = d[n][m]
    return sub, dele, ins


def flac_to_wav(src: Path, dst: Path) -> float:
    import av
    import numpy as np

    with av.open(str(src)) as c:
        rs = av.AudioResampler(format="s16", layout="mono", rate=16000)
        chunks = []
        for frame in c.decode(audio=0):
            for f in rs.resample(frame):
                chunks.append(f.to_ndarray().reshape(-1))
        for f in rs.resample(None):
            chunks.append(f.to_ndarray().reshape(-1))
    pcm = np.concatenate(chunks).astype("<i2")
    with wave.open(str(dst), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(16000)
        w.writeframes(pcm.tobytes())
    return len(pcm) / 16000


def utterances(subset_dir: Path, per_speaker: int):
    for spk in sorted((p for p in subset_dir.iterdir() if p.is_dir()), key=lambda p: int(p.name)):
        items: list[tuple[str, Path, str]] = []
        for chap in sorted((p for p in spk.iterdir() if p.is_dir()), key=lambda p: int(p.name)):
            trans = next(chap.glob("*.trans.txt"))
            for line in trans.read_text(encoding="utf-8").splitlines():
                uid, text = line.split(" ", 1)
                items.append((uid, chap / f"{uid}.flac", text))
        yield from sorted(items)[:per_speaker]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("root", type=Path)
    ap.add_argument("out", type=Path)
    ap.add_argument("--model", default="base")
    ap.add_argument("--per-speaker", type=int, default=1)
    a = ap.parse_args()
    lm = load_model(a.model)
    a.out.mkdir(parents=True, exist_ok=True)
    rows = []
    with tempfile.TemporaryDirectory() as tmp:
        for subset in ("test-clean", "test-other"):
            for uid, flac, ref_text in utterances(a.root / subset, a.per_speaker):
                wav = Path(tmp) / f"{uid}.wav"
                seconds = flac_to_wav(flac, wav)
                r = transcribe(lm, wav, "en")
                hyp_text = " ".join(c["text"] for c in r["cues"])
                row = {"subset": subset, "utterance": uid, "speaker": uid.split("-")[0], "seconds": round(seconds, 2),
                       "inferenceMs": r["workerTimings"]["inferenceMs"], "reference": ref_text, "hypothesis": hyp_text}
                for name, fn in (("strict", strict), ("normalized", normalized)):
                    ref, hyp = fn(ref_text), fn(hyp_text)
                    s, d, i = edits(ref, hyp)
                    row[name] = {"refWords": len(ref), "sub": s, "del": d, "ins": i}
                rows.append(row)
                n = row["normalized"]
                print(f"{subset} {uid} {seconds:5.1f}s  WER {(n['sub'] + n['del'] + n['ins']) / max(1, n['refWords']):.3f}", flush=True)

    def agg(sel, name):
        ref = sum(r[name]["refWords"] for r in sel)
        e = sum(r[name]["sub"] + r[name]["del"] + r[name]["ins"] for r in sel)
        return {"utterances": len(sel), "refWords": ref, "edits": e, "wer": round(e / max(1, ref), 4),
                "sub": sum(r[name]["sub"] for r in sel), "del": sum(r[name]["del"] for r in sel), "ins": sum(r[name]["ins"] for r in sel)}

    summary = {
        "createdAt": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "dataset": {"name": "LibriSpeech ASR corpus", "source": "https://www.openslr.org/12", "license": "CC BY 4.0",
                    "subsets": ["test-clean", "test-other"], "selection": f"first {a.per_speaker} utterance(s) by ID for every speaker"},
        "model": {"id": lm.repo, "revision": lm.revision, "computeType": lm.compute_type, "decoding": "beam 5, word timestamps, no VAD, no previous-text conditioning, language en"},
        "machine": f"{platform.system()} {platform.machine()} {platform.processor()}",
        "normalization": {"strict": "lowercase, hyphens to spaces, punctuation removed, apostrophes kept",
                          "normalized": "strict + Mr/Mrs/Dr spelled out + integers spelled out (LibriSpeech references spell both)"},
        "results": {s: {"strict": agg([r for r in rows if r["subset"] == s], "strict"), "normalized": agg([r for r in rows if r["subset"] == s], "normalized")}
                    for s in ("test-clean", "test-other")},
        "audioSeconds": round(sum(r["seconds"] for r in rows), 1),
        "inferenceSeconds": round(sum(r["inferenceMs"] for r in rows) / 1000, 1),
    }
    (a.out / "librispeech-wer.json").write_text(json.dumps({"summary": summary, "utterances": rows}, indent=2), encoding="utf-8")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
