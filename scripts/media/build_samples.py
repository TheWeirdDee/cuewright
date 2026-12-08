"""Build the attributed demo recording and held-out evaluation set from LibriSpeech.

Source: LibriSpeech ASR corpus (Panayotov et al., 2015), CC BY 4.0, via the Hugging Face dataset
hf-internal-testing/librispeech_asr_dummy at revision 5be91486e11a2d616f4ec5db8d3fd248585ac07a.

The demo recording concatenates consecutive utterances of one reader's chapter (speaker 1272,
chapter 128104) with 350 ms of silence between them. This concatenation is disclosed wherever the
sample is shown, and utterance boundaries are kept in the sample manifest.

Usage: python scripts/media/build_samples.py <source_dir_with_rows.json_and_flac> <output_dir>
"""
import hashlib
import json
import sys
import wave
from pathlib import Path

import av
import numpy as np

SR = 16_000
GAP = np.zeros(int(0.35 * SR), dtype=np.int16)
REVISION = "5be91486e11a2d616f4ec5db8d3fd248585ac07a"


def load(path: Path) -> np.ndarray:
    with av.open(str(path)) as c:
        rs = av.AudioResampler(format="s16", layout="mono", rate=SR)
        parts = [o.to_ndarray().reshape(-1) for f in c.decode(audio=0) for o in rs.resample(f)]
        parts += [o.to_ndarray().reshape(-1) for o in rs.resample(None)]
    return np.concatenate(parts).astype(np.int16)


def write(path: Path, pcm: np.ndarray) -> str:
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.tobytes())
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main(src: Path, out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    rows = [json.loads(l) for l in (src / "manifest.jsonl").read_text().splitlines() if l.strip()]
    chapter = [r for r in rows if r["speaker_id"] == 1272 and r["chapter_id"] == 128104]
    chapter.sort(key=lambda r: r["id"])

    pcm_parts, boundaries, texts, used = [], [], [], set()
    cursor = 0
    for r in chapter:
        a = load(src / "flac" / f"{r['id']}.flac")
        if cursor and (cursor + a.shape[0]) / SR > 80:
            break
        if pcm_parts:
            pcm_parts.append(GAP)
            cursor += GAP.shape[0]
        boundaries.append({"id": r["id"], "startMs": cursor * 1000 // SR, "endMs": (cursor + a.shape[0]) * 1000 // SR})
        pcm_parts.append(a)
        cursor += a.shape[0]
        texts.append(r["text"])
        used.add(r["id"])
    demo = np.concatenate(pcm_parts)
    sha = write(out / "librispeech-1272-128104.wav", demo)
    sample = {
        "id": "librispeech-1272-128104",
        "title": "LibriSpeech reading, speaker 1272, chapter 128104",
        "fileName": "librispeech-1272-128104.wav",
        "durationMs": demo.shape[0] * 1000 // SR,
        "sha256": sha,
        "license": "CC BY 4.0",
        "attribution": "LibriSpeech ASR corpus (Panayotov, Chen, Povey, Khudanpur, 2015), from LibriVox public-domain audiobooks. Consecutive utterances concatenated with 350 ms gaps.",
        "sourceUrl": f"https://huggingface.co/datasets/hf-internal-testing/librispeech_asr_dummy/tree/{REVISION}",
        "language": "en",
        "utterances": boundaries,
        "referenceText": " ".join(texts),
    }
    (out / "librispeech-1272-128104.json").write_text(json.dumps(sample, indent=2))

    heldout = [r for r in rows if r["id"] not in used]
    eval_dir = out / "eval"
    eval_dir.mkdir(exist_ok=True)
    items = []
    for r in heldout:
        a = load(src / "flac" / f"{r['id']}.flac")
        h = write(eval_dir / f"{r['id']}.wav", a)
        items.append({"id": r["id"], "speaker": r["speaker_id"], "durationMs": a.shape[0] * 1000 // SR, "sha256": h, "reference": r["text"]})
    (eval_dir / "heldout.json").write_text(json.dumps({"license": "CC BY 4.0", "revision": REVISION, "items": items}, indent=2))
    print(json.dumps({"demoMs": sample["durationMs"], "demoUtterances": len(boundaries), "heldout": len(items)}))


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
