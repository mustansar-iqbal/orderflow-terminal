from __future__ import annotations

import asyncio
import json
import random
import time
from collections.abc import Awaitable, Callable

import structlog
import websockets

from app.core.metrics import metrics

log = structlog.get_logger()
Handler = Callable[[str, dict, int], Awaitable[None]]  # stream, data, recv_ts_ms


def backoff_delay(attempt: int, base: float = 1.0, cap: float = 30.0) -> float:
    """Exponential backoff with full jitter."""
    return random.uniform(0, min(cap, base * 2 ** attempt))


class UpstreamStream:
    """One shared Binance WS connection. Streams are added/removed dynamically via
    SUBSCRIBE/UNSUBSCRIBE; the full desired set is re-subscribed after every reconnect."""

    def __init__(self, name: str, url: str, handler: Handler, on_connect: Callable[[], Awaitable[None]] | None = None):
        self.name, self.url, self.handler, self.on_connect = name, url, handler, on_connect
        self.desired: set[str] = set()
        self._ws: websockets.ClientConnection | None = None
        self._task: asyncio.Task | None = None
        self._id = 0
        self.last_msg = 0.0
        self._stopping = False

    def start(self) -> None:
        self._task = asyncio.create_task(self._run(), name=f"upstream-{self.name}")
        self._task.add_done_callback(self._on_done)

    def _on_done(self, task: asyncio.Task) -> None:
        """The reconnect loop must never end on its own: a silently dead task leaves the feed disconnected forever (seen after a network outage)."""
        if self._stopping:
            return
        err = "cancelled" if task.cancelled() else repr(task.exception())
        log.error("upstream_task_died_restarting", upstream=self.name, error=err)
        metrics.last_error = f"{self.name}: reconnect task died ({err}); restarted"
        self.start()

    async def stop(self) -> None:
        self._stopping = True
        if self._task:
            self._task.cancel()
            await asyncio.gather(self._task, return_exceptions=True)
        if self._ws:
            await self._ws.close()

    async def _send(self, method: str, streams: list[str]) -> None:
        if not streams or self._ws is None:
            return
        self._id += 1
        await self._ws.send(json.dumps({"method": method, "params": streams, "id": self._id}))

    async def subscribe(self, streams: list[str]) -> None:
        new = [s for s in streams if s not in self.desired]
        self.desired.update(new)
        try:
            await self._send("SUBSCRIBE", new)
        except Exception as e:  # reconnect loop will re-subscribe the desired set
            log.warning("subscribe_send_failed", upstream=self.name, error=str(e))

    async def unsubscribe(self, streams: list[str]) -> None:
        old = [s for s in streams if s in self.desired]
        self.desired.difference_update(old)
        try:
            await self._send("UNSUBSCRIBE", old)
        except Exception as e:
            log.warning("unsubscribe_send_failed", upstream=self.name, error=str(e))

    async def force_reconnect(self) -> None:
        if self._ws:
            await self._ws.close()

    async def _run(self) -> None:
        attempt = 0
        while True:
            try:
                async with websockets.connect(self.url, open_timeout=10, ping_interval=20, ping_timeout=20,
                                              max_queue=1024) as ws:
                    self._ws = ws
                    metrics.upstream_connected[self.name] = True
                    log.info("upstream_connected", upstream=self.name, streams=len(self.desired))
                    await self._send("SUBSCRIBE", sorted(self.desired))
                    if self.on_connect:
                        await self.on_connect()
                    connected_at = time.time()
                    async for raw in ws:
                        recv = int(time.time() * 1000)
                        self.last_msg = time.time()
                        msg = json.loads(raw)
                        if "stream" in msg:
                            await self.handler(msg["stream"], msg["data"], recv)
                        elif "error" in msg or ("code" in msg):
                            log.error("upstream_error_msg", upstream=self.name, msg=msg)
                            metrics.last_error = str(msg)
                    if time.time() - connected_at > 60:
                        attempt = 0
            except asyncio.CancelledError:
                raise
            except Exception as e:
                metrics.last_error = f"{self.name}: {type(e).__name__}: {e}"
                log.warning("upstream_error", upstream=self.name, error=metrics.last_error)
            finally:
                self._ws = None
                metrics.upstream_connected[self.name] = False
            metrics.reconnects[self.name] += 1
            delay = backoff_delay(attempt)
            attempt += 1
            log.info("upstream_reconnect_scheduled", upstream=self.name, in_s=round(delay, 2))
            await asyncio.sleep(delay)
