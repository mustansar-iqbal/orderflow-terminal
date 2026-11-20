import pytest

from app.core.liquidations import LiqError, LiqStore, parse_liquidation


def raw(side="SELL", ap="60000.5", z="0.5", q="0.7", p="59000", T=1_700_000_000_000, s="BTCUSDT"):
    return {"e": "forceOrder", "E": T + 5, "o": {"s": s, "S": side, "o": "LIMIT", "q": q, "p": p, "ap": ap,
                                                  "X": "FILLED", "l": "0.1", "z": z, "T": T}}


def test_sell_is_long_liquidation_with_exact_notional():
    ev = parse_liquidation(raw("SELL"), 1)
    assert ev["side"] == "LONG" and ev["order_side"] == "SELL"
    assert ev["price"] == 60000.5 and ev["qty"] == 0.5          # avg fill price x filled qty, not order p/q
    assert ev["usd"] == pytest.approx(30000.25) and ev["src"].startswith("binance:")


def test_buy_is_short_liquidation():
    assert parse_liquidation(raw("BUY"), 1)["side"] == "SHORT"


def test_falls_back_to_order_price_qty_when_fill_fields_empty():
    ev = parse_liquidation(raw(ap="0", z="0"), 1)
    assert ev["price"] == 59000 and ev["qty"] == 0.7


@pytest.mark.parametrize("bad", [None, [], {}, {"o": 1}, {"o": {"s": "X"}}, raw(side="HOLD"), raw(ap="abc"),
                                 raw(ap="0", p="0"), raw(z="-1"), raw(s=""), raw(ap="nan")])
def test_invalid_events_raise(bad):
    with pytest.raises(LiqError):
        parse_liquidation(bad, 1)


def test_store_rejects_counts_and_never_raises():
    st = LiqStore()
    assert st.ingest({"o": {}}) is None and st.ingest("junk") is None
    assert st.rejected == 2 and st.processed == 0 and st.last_error
    assert st.diag()["last_event_ms"] == 0  # no fabricated "last event"


def test_store_dedupes_identical_events():
    st = LiqStore()
    assert st.ingest(raw()) and st.ingest(raw()) is None
    assert st.ingest(raw(T=1_700_000_001_000))  # different timestamp = different event
    assert (st.received, st.processed, st.duplicates) == (3, 2, 1)


def test_history_bounded_and_ids_released():
    st = LiqStore(maxlen=2)
    for i in range(3):
        st.ingest(raw(T=1_700_000_000_000 + i))
    assert len(st.events) == 2 and len(st._ids) == 2
    assert st.ingest(raw(T=1_700_000_000_000))  # evicted event is no longer a duplicate
