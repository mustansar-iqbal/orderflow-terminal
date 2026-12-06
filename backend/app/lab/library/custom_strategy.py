# Custom Python Strategy: a documented template. Duplicate it, rename it, edit it.
#
# Available inside on_bar(self, ctx) - everything is CLOSED-bar data, orders fill from the NEXT candle:
#   ctx.current_bar            Bar: index, timestamp, open, high, low, close, volume, dt (UTC), ny_hour, ny_date, session
#   ctx.history / ctx.close    closed bars up to now (history[-1] is current; ctx.close[-20:] is a list of the last 20 closes)
#   ctx.sma/ema/rsi/atr(period, shift=0)   -> float or None while warming up; shift=1 = previous bar
#   ctx.macd(fast, slow, signal)           -> (macd, signal, hist) or None
#   ctx.bollinger_bands(period, mult)      -> (middle, upper, lower) or None
#   ctx.highest(period) / ctx.lowest(period)
#   ctx.position   .side ('long'/'short'/None) .size (signed) .entry_price .stop .take_profit .unrealized_pnl; falsy when flat
#   ctx.equity, ctx.balance, ctx.available_capital, ctx.costs, ctx.pending_orders, ctx.state (your dict), ctx.log(...)
#   ctx.buy(stop=, take_profit=, limit=, qty=|risk_pct=|pct_equity=, expire_bars=10, tag="")      open a long
#   ctx.sell(...)                                                                                 open a short
#   ctx.close_position(reason="signal", side=None)
#   ctx.stop_loss(price) / ctx.take_profit(price)   move the open position's levels (or set them for this bar's entries)
# Hooks: initialize(ctx), on_bar(ctx), on_order_filled(ctx, order), on_position_closed(ctx, trade)
# Without qty/risk_pct/pct_equity the size is the configured account risk % between the fill and your stop.
class CustomStrategy(Strategy):
    params = {"lookback": 20, "atr_len": 14, "sl_atr": 1.5, "rr": 2.0}

    def on_bar(self, ctx):
        p, bar = self.params, ctx.current_bar
        top, atr = ctx.highest(p["lookback"], shift=1), ctx.atr(p["atr_len"])  # shift=1: the N bars BEFORE this one
        if top is None or atr is None or ctx.position or ctx.pending_orders:
            return
        if bar.close > top:  # breakout of the prior N-bar high
            risk = atr * p["sl_atr"]
            ctx.buy(stop=bar.close - risk, take_profit=bar.close + risk * p["rr"], tag="breakout")

    def on_position_closed(self, ctx, trade):
        ctx.log(f"trade {trade.id} {trade.side} net={trade.net_pnl:.2f} R={trade.r_multiple:.2f} ({trade.exit_reason})")
