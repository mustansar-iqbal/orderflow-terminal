import asyncio

from app.binance.stream import UpstreamStream


async def _noop(*_):
    return None


def test_reconnect_task_restarts_if_it_dies_and_stays_stopped_after_stop():
    async def main():
        s = UpstreamStream("market", "ws://127.0.0.1:1/unreachable", _noop)  # connection refused: loop just backs off
        s.start()
        await asyncio.sleep(0.05)
        first = s._task
        first.cancel()  # simulate a stray cancellation killing the loop
        await asyncio.sleep(0.05)
        assert s._task is not first and not s._task.done()
        await s.stop()
        assert s._task.done()
    asyncio.run(main())
