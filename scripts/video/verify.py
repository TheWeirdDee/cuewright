"""Inspect the encoded submission artifact and generate a contact sheet."""
from pathlib import Path
import json, subprocess, re
import imageio_ffmpeg
from PIL import Image
root = Path(__file__).resolve().parents[2]
movie = root / "out/video/cuewright-demo.mp4"
ff = imageio_ffmpeg.get_ffmpeg_exe()
r = subprocess.run([ff, "-i", str(movie), "-af", "volumedetect", "-vn", "-f", "null", "-"], capture_output=True, text=True)
assert r.returncode == 0, r.stderr[-2000:]
assert "1920x1080" in r.stderr and "30 fps" in r.stderr
assert "Duration: 00:02:40.00" in r.stderr
assert "Audio: aac" in r.stderr and "Video: h264" in r.stderr
peak = float(re.search(r"max_volume: ([-0-9.]+) dB", r.stderr).group(1))
assert peak < 0, f"Clipping risk: {peak}"
frames = root / "tmp/video/encoded-check"; frames.mkdir(parents=True, exist_ok=True)
seconds = [0, 3, 17, 48, 65, 72, 80, 97, 113, 120, 128, 138, 147, 156, 159]
board = Image.new("RGB", (1440, 270 * 5), "#090909")
for i, sec in enumerate(seconds):
    target = frames / f"{sec}.jpg"
    subprocess.run([ff, "-y", "-loglevel", "error", "-ss", str(sec), "-i", str(movie), "-frames:v", "1", "-q:v", "2", str(target)], check=True)
    im = Image.open(target); im.thumbnail((480, 270)); board.paste(im, ((i % 3) * 480, (i // 3) * 270))
board.save(root / "out/video/contact-sheet.jpg")
report = {"durationSeconds": 160, "width": 1920, "height": 1080, "fps": 30, "video": "h264", "audio": "aac", "peakDb": peak, "bytes": movie.stat().st_size, "decodedSuccessfully": True}
(root / "out/video/media-verification.json").write_text(json.dumps(report, indent=2))
print(json.dumps(report))
