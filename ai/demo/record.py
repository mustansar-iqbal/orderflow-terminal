"""Records the dashboard (served from loopback) to ai/demo/output/ai_agents_workflow_demo.mp4: headless Chromium + CDP screencast -> ffmpeg (H.264, 1920x1080, 30 fps).
Run (needs serve.py running):  ai/demo/.tools/bin/python ai/demo/record.py [port]
"""
import base64, shutil, subprocess, sys, tempfile, time
from pathlib import Path

import imageio_ffmpeg
from playwright.sync_api import sync_playwright

PORT = sys.argv[1] if len(sys.argv) > 1 else "8765"
OUT = Path(__file__).parent / "output" / "ai_agents_workflow_demo.mp4"
CHROMIUM = Path.home() / "Library/Caches/ms-playwright/chromium-1194/chrome-mac/Chromium.app/Contents/MacOS/Chromium"
FF = imageio_ffmpeg.get_ffmpeg_exe()
tmp = Path(tempfile.mkdtemp(prefix="demo_frames_"))
frames: list[tuple[float, Path]] = []

BADGES = '<div class="row"><span class="badge b-demo">DEMO MODE</span><span class="badge b-syn">SYNTHETIC DATA</span><span class="badge b-bed">BEDROCK DISCONNECTED</span><span class="badge b-sim">SIMULATION ONLY</span></div>'


def main() -> None:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=str(CHROMIUM), args=["--no-sandbox", "--force-device-scale-factor=1"])
        pg = b.new_page(viewport={"width": 1920, "height": 1080})
        cdp = pg.context.new_cdp_session(pg)

        def on_frame(e):
            f = tmp / f"{len(frames):06d}.jpg"
            f.write_bytes(base64.b64decode(e["data"]))
            frames.append((e["metadata"]["timestamp"], f))
            cdp.send("Page.screencastFrameAck", {"sessionId": e["sessionId"]})

        cdp.on("Page.screencastFrame", on_frame)
        pg.goto(f"http://127.0.0.1:{PORT}/index.html")
        wait = pg.wait_for_timeout
        cap = lambda t, s: (pg.evaluate("t=>demo.caption(t)", t), wait(int(s * 1000)))  # noqa: E731
        card = lambda h: pg.evaluate("h=>demo.card(h)", h)  # noqa: E731
        click = lambda sel: pg.click(sel)  # noqa: E731
        tab = lambda k: pg.click(f".tab[data-k={k}]")  # noqa: E731
        agent = lambda a: pg.select_option("#agentsel", a)  # noqa: E731
        done = lambda: pg.evaluate("demo.state().step") == 6  # noqa: E731

        def until_done(limit=90):
            for _ in range(limit * 10):
                if done():
                    return
                wait(100)
            raise RuntimeError("workflow did not finish")

        card(f'<h1>AI Trading <span>Intelligence</span></h1><p>Interactive demo of the 7-agent analysis pipeline</p>{BADGES}<p style="font-size:17px">Offline. Deterministic. Synthetic BTCUSDT data and a mock model provider. Zero Bedrock, AWS, market or trading calls.</p>')
        wait(300)
        cdp.send("Page.startScreencast", {"format": "jpeg", "quality": 92, "maxWidth": 1920, "maxHeight": 1080, "everyNthFrame": 1})
        wait(7000); card(None); wait(800)
        # 1 intro + overview
        cap("Header: DEMO MODE, SYNTHETIC DATA, BEDROCK DISCONNECTED, SIMULATION ONLY", 5)
        cap("Synthetic BTCUSDT market overview (SYNTHETIC) - the snapshot carries no indicators; RSI/ATR here are display only", 6)
        cap("Real workflow: 4 analysts run in parallel, then bull + bear in parallel, a code-only debate, then the trader", 6)
        # 2 scenario A at 0.5x
        click("[data-speed='0.5']")
        cap("Scenario A - Bullish setup. Start Demo", 2.5)
        click("#b-start")
        cap("Stage 1: the real collector builds one frozen snapshot from synthetic data (no live connection)", 4.5)
        cap("Stage 2: Trend, Structure, Orderflow and Momentum run in parallel (MOCK MODEL OUTPUT, real guards)", 5.5)
        pg.evaluate("demo.caption(null)")
        # pause / resume demo mid-run
        for _ in range(200):
            if pg.evaluate("demo.state().step") >= 2: break
            wait(100)
        click("#b-pause"); cap("Pause preserves progress", 2.5); click("#b-resume"); cap("Resume continues the workflow", 2)
        cap("Stage 3: Bull and Bear researchers run in parallel on byte-identical input", 5)
        until_done(); pg.evaluate("demo.caption(null)")
        wait(1500)
        # 3 agent reports
        click("[data-speed='1']")
        tab("agent")
        for a, t in (("trend", "Trend Analyst: input summary, synthetic values, evidence ids, validators"), ("structure", "Structure Analyst: BOS event cited from a confirmed candle - checked by the real guard"),
                     ("orderflow", "Orderflow Analyst: only reliable (verified footprint + book) ids may support a direction"), ("momentum", "Momentum Analyst: indicators are not in the snapshot")):
            agent(a); cap(t, 5.5)
        click("#b-ev"); cap("Hide Evidence / Hide Detailed Reasoning toggles", 2.5); click("#b-rs"); wait(1800); click("#b-ev"); click("#b-rs"); wait(500)
        agent("bull"); cap("Bull Researcher: supporting arguments, risks, assumptions, invalidation", 5)
        agent("bear"); cap("Bear Researcher: independent; never sees the bull thesis", 5)
        tab("debate"); cap("Debate: code only (synthesize_debate). Not a model call.", 6)
        tab("trader"); cap("Trader: synthetic entry, stop, targets, risk/reward - all values SYNTHETIC", 7)
        tab("final"); cap("Final decision: LONG, because every real code gate passed", 6)
        pg.evaluate("demo.caption(null)"); pg.evaluate("document.getElementById('panel').scrollTop=9999"); wait(3500)
        # step back / forward demo
        click("#b-back"); click("#b-back"); cap("Step Back / Step Forward inspect individual stages", 3)
        click("#b-fwd"); wait(1500); click("#b-fwd"); wait(1500)
        # 4 scenario B
        click("[data-sc='B']"); click("[data-speed='1']"); cap("Scenario B - Bearish setup", 2.5); click("#b-start"); pg.evaluate("demo.caption(null)")
        until_done(); wait(800); tab("trader"); cap("SHORT: all four analysts bearish, bear conviction HIGH, synthetic levels", 5.5)
        tab("final"); cap("Final decision: SHORT (simulation only)", 5)
        # 5 scenario C
        click("[data-sc='C']"); cap("Scenario C - Insufficient evidence: footprint unverified, order book unavailable", 4.5); click("#b-start"); pg.evaluate("demo.caption(null)")
        until_done(); wait(800); tab("agent"); agent("orderflow"); cap("Orderflow: insufficient_data - unverified footprint can never support a direction", 6)
        agent("trader"); cap("Mock trader over-reaches with LONG; the REAL directional gate withholds it (audit only)", 7)
        tab("final"); cap("Final decision: WAIT - fail-closed, never forced to LONG or SHORT", 6)
        pg.evaluate("demo.caption(null)"); pg.evaluate("document.getElementById('panel').scrollTop=9999"); wait(4500)
        click("#b-reset"); cap("Reset restores the initial state; Run Again / Replay Full Workflow re-run it", 4)
        st = pg.evaluate("demo.state()")["net"]
        card(f'<h1>Safety confirmation</h1>{BADGES}<p>Bedrock calls <b>0</b> · AWS calls <b>0</b> · External model calls <b>0</b> · Live market requests <b>0</b> · Trading requests <b>0</b></p>'
             f'<p>Network calls made by this page: <b>{st["total"]}</b> · Execution mode: SIMULATION ONLY</p><p style="font-size:17px">All data synthetic. All agent output from a deterministic mock provider. Real code executed: collector, evidence builders, Pydantic schemas, guards, directional gates, debate synthesis, run_analysis orchestration.</p>')
        wait(10000)
        cdp.send("Page.stopScreencast"); b.close()

    # Frames -> constant 30fps via concat durations
    lst = tmp / "list.txt"
    with lst.open("w") as f:
        for i, (ts, path) in enumerate(frames):
            dur = (frames[i + 1][0] - ts) if i + 1 < len(frames) else 0.5
            f.write(f"file '{path}'\nduration {max(dur, 0.001):.4f}\n")
        f.write(f"file '{frames[-1][1]}'\n")
    OUT.parent.mkdir(exist_ok=True)
    subprocess.run([FF, "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(lst), "-vf", "fps=30,scale=1920:1080:flags=lanczos,format=yuv420p", "-c:v", "libx264", "-preset", "slow",
                    "-crf", "17", "-movflags", "+faststart", "-r", "30", str(OUT)], check=True)
    print(f"{len(frames)} screencast frames -> {OUT} ({OUT.stat().st_size / 1e6:.1f} MB, {frames[-1][0] - frames[0][0]:.0f}s)")
    shutil.rmtree(tmp, ignore_errors=True)


main()
