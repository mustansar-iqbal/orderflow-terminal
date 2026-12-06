# RSI Reversal: long below the oversold level, short above overbought; exit early when RSI returns to the exit level.
class RsiReversal(Strategy):
    params = {"rsi_len": 14, "oversold": 30, "overbought": 70, "exit_level": 50, "atr_len": 14, "sl_atr": 1.5, "rr": 2.0}

    def on_bar(self, ctx):
        p, px = self.params, ctx.current_bar.close
        r, atr = ctx.rsi(p["rsi_len"]), ctx.atr(p["atr_len"])
        if r is None or atr is None:
            return
        pos = ctx.position
        if pos.is_long and r >= p["exit_level"] or pos.is_short and r <= p["exit_level"]:
            ctx.close_position(reason="rsi_exit")
        if not pos and not ctx.pending_orders:
            risk = atr * p["sl_atr"]
            if r < p["oversold"]:
                ctx.buy(stop=px - risk, take_profit=px + risk * p["rr"], tag="rsi_oversold")
            elif r > p["overbought"]:
                ctx.sell(stop=px + risk, take_profit=px - risk * p["rr"], tag="rsi_overbought")
