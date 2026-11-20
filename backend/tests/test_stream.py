from app.binance.stream import backoff_delay


def test_backoff_bounded_with_jitter():
    vals = [backoff_delay(a) for a in range(12) for _ in range(20)]
    assert all(0 <= v <= 30 for v in vals) and len(set(vals)) > 100
    assert max(backoff_delay(0) for _ in range(50)) <= 1.0
