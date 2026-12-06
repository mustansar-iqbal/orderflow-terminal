"""Live acceptance probe against a RUNNING backend (real Binance data). Usage: python experiments/live_probe.py [port] [symbol] [interval]

Subscribes over the same WS protocol as the UI, prints the snapshot price block, the first live klines and the independent
REST comparison from /api/price-check. Nothing here is mocked."""
import asyncio
import json
import sys
import time

import httpx
import websockets

PORT = sys.argv[1] if len(sys.argv) > 1 else "8000"
SYM = sys.argv[2] if len(sys.argv) > 2 else "BTCUSDT"
IV = sys.argv[3] if len(sys.argv) > 3 else "2m"


async def main() -> None:
    async with websockets.connect(f"ws://localhost:{PORT}/ws", max_size=None) as ws:
        await ws.send(json.dumps({"op": "subscribe", "symbol": SYM, "interval": IV, "group": 10}))
        t0, n = time.time(), {}
        while time.time() - t0 < 14:
            m = json.loads(await asyncio.wait_for(ws.recv(), 10))
            ty = m["type"]
            n[ty] = n.get(ty, 0) + 1
            if ty == "snapshot":
                print("snapshot", IV, "klines", len(m["klines"]), "last2", m["klines"][-2:], "partial", m.get("partial_klines"))
                print("  price", {x: m["price"][x] for x in ("last", "bbo", "mark")}, "footprint candles", len(m["footprint"]))
            if ty == "kline" and n[ty] < 4:
                print("kline", m["interval"], m["k"], "partial", m.get("partial"))
            if ty == "status" and n[ty] == 10:
                print("status price", json.dumps(m["price"])[:700])
        print("message counts", n)
        r = httpx.get(f"http://localhost:{PORT}/api/price-check", params={"symbol": SYM}, timeout=15).json()
        print(json.dumps(r, indent=1))
    if IV == "2m":  # independent: raw Binance 1m -> pair them by hand, compare with what the backend serves
        raw = httpx.get("https://fapi.binance.com/fapi/v1/klines", params={"symbol": SYM, "interval": "1m", "limit": 12}, timeout=15).json()
        mine = httpx.get(f"http://localhost:{PORT}/api/klines", params={"symbol": SYM, "interval": "2m", "limit": 4}).json()
        byt = {int(k[0]): k for k in raw}
        for c in mine:
            a, b = byt.get(c[0]), byt.get(c[0] + 60_000)
            if not a or not b:
                print("2m", c[0], "(window edge / forming, no full raw pair)", c[:5])
                continue
            exp = [float(a[1]), max(float(a[2]), float(b[2])), min(float(a[3]), float(b[3])), float(b[4]), float(a[5]) + float(b[5])]
            ok = [round(x, 6) for x in exp] == [round(x, 6) for x in (c[1], c[2], c[3], c[4], c[5])]
            print("2m", c[0], "OK" if ok else "MISMATCH", "ours", c[1:6], "raw", exp)


asyncio.run(main())
