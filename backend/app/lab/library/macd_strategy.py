# MACD Strategy: long when the MACD line crosses above its signal line, short on the opposite cross; stop beyond the ATR, target at R multiples.
class MacdStrategy(Strategy):
    params = {"fast": 12, "slow": 26, "signal": 9, "atr_len": 14, "sl_atr": 2.0, "rr": 2.0}

    def on_bar(self, ctx):
        p = self.params
        now, prev, atr = ctx.macd(p["fast"], p["slow"], p["signal"]), ctx.macd(p["fast"], p["slow"], p["signal"], shift=1), ctx.atr(p["atr_len"])
        if now is None or prev is None or atr is None:
            return
        px, risk = ctx.current_bar.close, atr * p["sl_atr"]
        if prev[0] <= prev[1] and now[0] > now[1]:
            ctx.close_position(side="short")
            ctx.buy(stop=px - risk, take_profit=px + risk * p["rr"], tag="macd_up")
        elif prev[0] >= prev[1] and now[0] < now[1]:
            ctx.close_position(side="long")
            ctx.sell(stop=px + risk, take_profit=px - risk * p["rr"], tag="macd_down")
