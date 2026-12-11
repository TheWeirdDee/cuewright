"""Align captions to the generated voice using local speech recognition, retaining the approved script wording."""
from pathlib import Path
import json, subprocess, sys, difflib, re, hashlib, os
import imageio_ffmpeg

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "workers"))
os.environ.setdefault("HF_HUB_OFFLINE", "1")
from cuewright_workers.asr import load_model, transcribe

public = ROOT / "tmp/video/public"
scenes = json.loads((public / "narration.json").read_text())
ff = imageio_ffmpeg.get_ffmpeg_exe()
model = None
captions = []
norm = lambda s: re.sub(r"[^\w]", "", s.lower())
for scene in scenes:
    source = public / scene["audio"]
    cache = public / f"align-{scene['id']}.json"
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    if cache.exists() and (data := json.loads(cache.read_text())).get("digest") == digest:
        words = data["words"]
    else:
        wav = public / f"align-{scene['id']}.wav"
        subprocess.run([ff, "-y", "-loglevel", "error", "-i", str(source), "-ar", "16000", "-ac", "1", str(wav)], check=True)
        if model is None: model = load_model("base")
        words = transcribe(model, wav, "en")["words"]
        cache.write_text(json.dumps({"digest": digest, "words": words}))
    approved = scene["text"].split()
    spoken = [w["text"].strip() for w in words]
    mapping = {}
    for block in difflib.SequenceMatcher(a=[norm(w) for w in approved], b=[norm(w) for w in spoken], autojunk=False).get_matching_blocks():
        for n in range(block.size): mapping[block.a + n] = block.b + n
    for start in range(0, len(approved), 7):
        end = min(start + 7, len(approved))
        idx = [mapping[i] for i in range(start, end) if i in mapping]
        if idx:
            begin = words[min(idx)]["startMs"] / 1000
            finish = words[max(idx)]["endMs"] / 1000
        else:
            begin = start / len(approved) * scene["spoken"]
            finish = end / len(approved) * scene["spoken"]
        captions.append({"start": scene["start"] + .3 + begin, "end": scene["start"] + .3 + finish + .12, "text": " ".join(approved[start:end])})
    print(f"Aligned scene {scene['id'] + 1}", flush=True)
captions.sort(key=lambda c: c["start"])
for i in range(len(captions) - 1): captions[i]["end"] = min(captions[i]["end"], captions[i + 1]["start"])
(public / "captions.json").write_text(json.dumps(captions, indent=2))
def stamp(t):
    ms = round(t * 1000); return f"{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02},{ms % 1000:03}"
out = ROOT / "out/video"; out.mkdir(parents=True, exist_ok=True)
(out / "cuewright-demo.srt").write_text("\n\n".join(f"{i+1}\n{stamp(c['start'])} --> {stamp(c['end'])}\n{c['text']}" for i,c in enumerate(captions)) + "\n", encoding="utf-8")
print(f"Created {len(captions)} caption cues")
