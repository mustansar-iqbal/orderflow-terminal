"""Upstream reconnection against a real local WebSocket server (no Binance needed): the connection is dropped
mid-stream; the client must reconnect, re-SUBSCRIBE the desired streams, keep delivering events, and the
LiqStore must keep events received before the drop."""
import asyncio
import json

import websockets

from app.binance.stream import UpstreamStream
from app.core.liquidations import LiqStore


def ev(t):
    return {"e": "forceOrder", "E": t, "o": {"s": "BTCUSDT", "S": "SELL", "p": "1", "ap": "60000", "q": "1", "z": "1", "X": "FILLED", "T": t}}


async def test_reconnect_resubscribes_and_keeps_history(monkeypatch):
    monkeypatch.setattr("app.binance.stream.backoff_delay", lambda *a, **k: 0.05)
    subs: list[list[str]] = []
    conns = 0

    async def server(ws):
        nonlocal conns
        conns += 1
        n = conns
        async for raw in ws:
            m = json.loads(raw)
            subs.append(m["params"])
            await ws.send(json.dumps({"stream": "!forceOrder@arr", "data": ev(1_700_000_000_000 + n)}))
            if n == 1:
                await ws.close()  # simulate a dropped upstream
                return

    store = LiqStore()

    async def handler(stream, data, recv):
        store.ingest(data, recv)

    async with websockets.serve(server, "127.0.0.1", 0) as srv:
        port = srv.sockets[0].getsockname()[1]
        up = UpstreamStream("market", f"ws://127.0.0.1:{port}", handler)
        up.desired.add("!forceOrder@arr")
        up.start()
        for _ in range(100):
            if store.processed >= 2:
                break
            await asyncio.sleep(0.05)
        await up.stop()
    assert conns >= 2 and subs[0] == subs[1] == ["!forceOrder@arr"]
    assert [e["ts"] for e in store.events] == [1_700_000_000_001, 1_700_000_000_002]  # pre-drop event preserved
