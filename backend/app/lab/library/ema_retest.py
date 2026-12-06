# EMA Retest: trade with a sloping trend EMA when price pulls back to the pullback EMA, trades through it, and closes back on the trend side.
class EmaRetest(Strategy):
    params = {"ema": 21, "trend_ema": 100, "atr_len": 14, "sl_atr": 1.5, "rr": 2.0, "cooldown": 3}

    def initialize(self, ctx):
        ctx.state["last_signal"] = -10**9

    def on_bar(self, ctx):
        p, bar = self.params, ctx.current_bar
        e, t, t1, atr = ctx.ema(p["ema"]), ctx.ema(p["trend_ema"]), ctx.ema(p["trend_ema"], shift=1), ctx.atr(p["atr_len"])
        if None in (e, t, t1, atr) or ctx.position or ctx.pending_orders:
            return
        if bar.index - ctx.state["last_signal"] <= p["cooldown"]:
            return
        risk = atr * p["sl_atr"]
        if e > t and t > t1 and bar.low <= e < bar.close:
            ctx.state["last_signal"] = bar.index
            ctx.buy(stop=bar.close - risk, take_profit=bar.close + risk * p["rr"], tag="ema_retest_long")
        elif e < t and t < t1 and bar.high >= e > bar.close:
            ctx.state["last_signal"] = bar.index
            ctx.sell(stop=bar.close + risk, take_profit=bar.close - risk * p["rr"], tag="ema_retest_short")
