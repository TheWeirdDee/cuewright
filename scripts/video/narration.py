"""Generate the submission narration from verified capture metadata. Credentials stay in ignored .env.video."""
from __future__ import annotations
import argparse
import json
import os
from pathlib import Path
import subprocess
import wave
import requests
import imageio_ffmpeg
from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parents[2]
ap = argparse.ArgumentParser()
ap.add_argument("capture", type=Path)
ap.add_argument("--out", type=Path, default=ROOT / "tmp/video/public")
a = ap.parse_args()
proof = json.loads((a.capture / "proof.json").read_text())
env = {**dotenv_values(ROOT / ".env.video"), **os.environ}
key = env.get("CARTESIA_API_KEY")
if not key:
    raise SystemExit("Cartesia credential missing from .env.video")
voice = env.get("CARTESIA_VOICE_ID", "f4c33650-23a7-43bd-8199-1af16815e58a")
paid = f"{int(proof['accounting']['paid']) / 1_000_000:.6f}"
refund = f"{int(proof['accounting']['refunded']) / 1_000_000:.6f}"
texts = [
    "Cuewright turns recordings into subtitles, pays workers only for accepted work, and replaces a stalled worker so one failed section doesn't hold up the whole file. Here's the result, on Aevum Testnet.",
    "On a wallet-owned job, I review the estimate and approve a spending cap. For this recovery walkthrough, I'm using Cuewright's sponsored testnet demo, so anyone can reproduce it without a wallet. Here's its funded budget. From here through the refund, you're seeing the same demo job.",
    "Cuewright splits the recording into sections. Its agent assigns work using signed worker quotes. A separate verifier, operated by Cuewright, checks the returned text. Each accepted section has its own payment receipt. The agent can only spend within the approved limits.",
    "Now we deliberately interrupt one of our own test workers while it holds an active section. Its deadline passes, and that expired assignment goes unpaid. The agent reassigns the same section. The replacement delivers, the result passes the verifier's checks, and this payment goes to the replacement worker. The wait is shortened here.",
    f"All five sections are complete. Here's the actual subtitle file, ready for an editor. The contract paid {paid} test U S D and returned {refund} to the demo wallet. The job closes with zero left in escrow.",
    "The owner can also stop the agent. In this separate wallet-owned job, I revoke its authority. Once Aevum confirms the transaction, the job shows that the agent is revoked. Closing the job and refunding its remaining budget is a separate cancellation action.",
    "These links open the actual transactions on Aevum Testnet. This receipt records the replacement payment. This one records the job closing and the unused budget coming back. The worker payments and the refund add up to the amount funded. Every number is verifiable.",
    "Open the completed run to download the subtitles and check every payment for yourself. That's Cuewright.",
]
slots = [13, 26, 20, 27, 23, 22, 22, 7]
titles = ["Subtitles. Delivered.", "One approved budget.", "Pay for accepted work.", "One worker stalls. Work continues.", "A usable file. A settled budget.", "Your agent. Your authority.", "Don't take our word for it.", "Try the completed run."]
a.out.mkdir(parents=True, exist_ok=True)
ff = imageio_ffmpeg.get_ffmpeg_exe()
segments = []
start = 0
for i, (text, duration, title) in enumerate(zip(texts, slots, titles)):
    raw = a.out / f"voice-{i}-raw.wav"
    final = a.out / f"voice-{i}.wav"
    signature = json.dumps({"text": text, "voice": voice, "model": "sonic-latest"}, sort_keys=True)
    stamp = a.out / f"voice-{i}.json"
    if not raw.exists() or not stamp.exists() or stamp.read_text() != signature:
        r = requests.post("https://api.cartesia.ai/tts/bytes", headers={"X-API-Key": key, "Cartesia-Version": "2026-08-14"}, json={"model_id": "sonic-latest", "transcript": text, "voice": {"id": voice}, "language": "en", "output_format": {"container": "wav", "encoding": "pcm_s16le", "sample_rate": 44100}}, timeout=90)
        if not r.ok:
            raise SystemExit(f"Cartesia HTTP {r.status_code} for segment {i}; credential not displayed")
        raw.write_bytes(r.content)
        stamp.write_text(signature)
    # Streaming WAV headers may use unknown sizes. FFmpeg normalises them before measuring.
    normal = a.out / f"voice-{i}-normal.wav"
    subprocess.run([ff, "-y", "-loglevel", "error", "-i", str(raw), "-c:a", "pcm_s16le", str(normal)], check=True)
    with wave.open(str(normal)) as w:
        spoken = w.getnframes() / w.getframerate()
    speed = max(1.0, spoken / (duration - 0.9))
    if speed > 1.22:
        raise SystemExit(f"Segment {i} needs a shorter script: {spoken:.1f}s for {duration}s slot")
    subprocess.run([ff, "-y", "-loglevel", "error", "-i", str(normal), "-af", f"atempo={speed},loudnorm=I=-16:TP=-1.5:LRA=8", "-ar", "48000", "-c:a", "pcm_s16le", str(final)], check=True)
    with wave.open(str(final)) as w:
        actual = w.getnframes() / w.getframerate()
    segments.append({"id": i, "start": start, "duration": duration, "title": title, "text": text, "audio": final.name, "spoken": actual, "voice": "Bronwen / Cartesia"})
    print(f"Narration {i + 1}/8: {actual:.1f}s in {duration}s slot", flush=True)
    start += duration
(a.out / "narration.json").write_text(json.dumps(segments, indent=2))
(a.out / "narration.txt").write_text("\n\n".join(f"{s['start']:03d}s — {s['title']}\n{s['text']}" for s in segments))
print(f"Timeline: {start}s")
