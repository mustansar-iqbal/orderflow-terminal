"""Screenshots the offline dashboard (headless Chromium, file:// only) and encodes dist/demo.mp4. Run after build.py."""
import json, re, subprocess, sys
from pathlib import Path

import imageio_ffmpeg

HERE = Path(__file__).resolve().parent
CHROME = Path.home() / "Library/Caches/ms-playwright/chromium-1194/chrome-mac/Chromium.app/Contents/MacOS/Chromium"
SECONDS_PER_FRAME = 3.5

html = (HERE / "dist/dashboard.html").read_text()
scen = json.loads(re.search(r"const D = (\{.*?\n\});\nconst S", html, re.S).group(1))["scenarios"]
seen, firsts = set(), []
for s in scen:
    if s["group"] not in seen:
        seen.add(s["group"]); firsts.append(s)
frames = [f"s={s['id']}" for s in firsts] + [f"f=reject&s={next(s['id'] for s in scen if s['verdict'] == 'reject')}"]

out = HERE / "frames"
out.mkdir(exist_ok=True)
for old in out.glob("*.png"):
    old.unlink()
for i, h in enumerate(frames):
    png = out / f"{i:03d}.png"
    try:  # headless Chromium writes the PNG then lingers; the timeout is the exit
        subprocess.run([str(CHROME), "--headless=new", "--disable-gpu", "--hide-scrollbars", "--virtual-time-budget=1500", f"--user-data-dir={HERE/'.chrome'}",
                        "--window-size=1280,808", f"--screenshot={png}", f"file://{HERE/'dist/dashboard.html'}#{h}"],
                       timeout=8, capture_output=True)
    except subprocess.TimeoutExpired:
        pass
    assert png.exists(), f"no frame for {h}"
    print(png.name, h, flush=True)

subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-loglevel", "error", "-framerate", f"1/{SECONDS_PER_FRAME}", "-i", str(out / "%03d.png"),
                "-vf", "crop=1280:720:0:0,format=yuv420p", "-r", "30", "-c:v", "libx264", "-movflags", "+faststart", str(HERE / "dist/demo.mp4")], check=True)
print("dist/demo.mp4", len(frames) * SECONDS_PER_FRAME, "s")
