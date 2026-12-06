# Bollinger Bands mean reversion: fade a close outside the bands, target the middle band, stop an ATR beyond the entry candle's extreme.
class BollingerBands(Strategy):
    params = {"period": 20, "mult": 2.0, "atr_len": 14, "sl_atr": 1.0}

    def on_bar(self, ctx):
        p, bar = self.params, ctx.current_bar
        bb, atr = ctx.bollinger_bands(p["period"], p["mult"]), ctx.atr(p["atr_len"])
        if bb is None or atr is None or ctx.position or ctx.pending_orders:
            return
        mid, upper, lower = bb
        if bar.close < lower:
            ctx.buy(stop=bar.low - atr * p["sl_atr"], take_profit=mid, tag="bb_lower")
        elif bar.close > upper:
            ctx.sell(stop=bar.high + atr * p["sl_atr"], take_profit=mid, tag="bb_upper")
