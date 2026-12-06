# EMA Crossover: long when the fast EMA crosses above the slow EMA, short on the opposite cross.
# Orders are decided on the CLOSE of a candle and fill at the next open.
class EmaCrossover(Strategy):
    params = {"fast": 9, "slow": 21, "atr_len": 14, "sl_atr": 1.5, "rr": 2.0}

    def on_bar(self, ctx):
        p = self.params
        f, s = ctx.ema(p["fast"]), ctx.ema(p["slow"])
        f1, s1 = ctx.ema(p["fast"], shift=1), ctx.ema(p["slow"], shift=1)
        atr = ctx.atr(p["atr_len"])
        if None in (f, s, f1, s1, atr):
            return  # indicators still warming up
        px = ctx.current_bar.close
        risk = atr * p["sl_atr"]
        if f1 <= s1 and f > s:
            ctx.close_position(side="short")
            ctx.buy(stop=px - risk, take_profit=px + risk * p["rr"], tag="ema_cross_up")
        elif f1 >= s1 and f < s:
            ctx.close_position(side="long")
            ctx.sell(stop=px + risk, take_profit=px - risk * p["rr"], tag="ema_cross_down")
