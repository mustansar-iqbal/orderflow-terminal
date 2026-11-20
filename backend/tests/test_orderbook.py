from app.core.orderbook import BookState, OrderBook


def ev(U, u, pu, b=(), a=()):
    return {"U": U, "u": u, "pu": pu, "b": [list(map(str, x)) for x in b], "a": [list(map(str, x)) for x in a]}


SNAP = {"lastUpdateId": 100, "bids": [["10", "1"], ["9", "2"]], "asks": [["11", "1"], ["12", "2"]]}


def test_sync_with_buffer_and_removal():
    ob = OrderBook()
    ob.on_diff(ev(90, 99, 89, b=[(10, 50)]))           # older than snapshot -> dropped
    ob.on_diff(ev(98, 105, 97, b=[(10, 3)], a=[(11, 0)]))  # straddles snapshot -> first applied
    ob.on_diff(ev(106, 110, 105, b=[(8, 4)]))
    assert ob.load_snapshot(SNAP)
    assert ob.state is BookState.SYNCED and ob.last_u == 110
    bids, asks = ob.top(5)
    assert bids == [[10.0, 3.0], [9.0, 2.0], [8.0, 4.0]] and asks == [[12.0, 2.0]]


def test_gap_forces_resync():
    ob = OrderBook()
    ob.load_snapshot(SNAP)
    assert ob.on_diff(ev(101, 102, 100, b=[(10, 2)]))
    assert not ob.on_diff(ev(110, 111, 105))  # pu != last_u
    assert ob.state is BookState.WAITING_SNAPSHOT and ob.resyncs == 1


def test_snapshot_too_old_rejected():
    ob = OrderBook()
    ob.on_diff(ev(200, 210, 199))  # first buffered event starts after snapshot id
    assert not ob.load_snapshot(SNAP)


def test_imbalance_and_cross_check():
    ob = OrderBook()
    ob.load_snapshot(SNAP)
    assert ob.imbalance() == 0 and not ob.crossed()


def test_duplicate_and_gap_counters_and_freshness():
    ob = OrderBook()
    ob.load_snapshot(SNAP)
    assert ob.last_update_ms > 0
    assert ob.on_diff(ev(101, 102, 100, b=[(10, 2)]))
    assert ob.on_diff(ev(95, 99, 94)) and ob.duplicates == 1  # replayed/stale diff ignored, book unchanged
    assert ob.top(1)[0] == [[10.0, 2.0]]
    assert not ob.on_diff(ev(110, 111, 105)) and ob.gaps == 1 and ob.state is BookState.WAITING_SNAPSHOT
