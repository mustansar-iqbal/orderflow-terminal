# Outside Bar Continuation ("One Candle" model): a mechanical reading of the JadeCap video idea. Run on a 5m (or 1m/15m) chart.
# 1) Build 1h candles from the lower-timeframe stream (UTC hours). When an hour CLOSES as an outside bar, it sets the bias:
#    bullish = sweeps the prior hour's low and closes above its high; bearish = the mirror image.
# 2) Only at a range extreme: the outside bar's low (high) must be the lowest low (highest high) of the last `swing_hours` hours.
# 3) Trade ONLY the next hour: wait for price to retrace through that hour's open (discount for longs, premium for shorts), then take the first
#    displacement 3-candle FVG back in the bias direction with a limit at the FVG midpoint. Stop beyond the hour's extreme (distance must be between `min_risk_atr` and `max_risk_atr` ATR), target `rr` R.
# 4) Exit at the time limit (`hold_hours` from the trade hour's start) or when a 5m close breaks the outside bar's far side (invalidation).
# The video is discretionary; these rules are an interpretation, not the author's exact method.
HOUR = 3_600_000


class OutsideBarContinuation(Strategy):
    params = {"swing_hours": 24, "atr_len": 14, "disp_atr_mult": 0.6, "fvg_min_atr": 0.05, "entry_valid_bars": 6,
              "sl_buffer_atr": 0.1, "min_risk_atr": 0.5, "max_risk_atr": 6.0, "rr": 3.0, "hold_hours": 2}

    def initialize(self, ctx):
        ctx.state.update(hours=[], cur=None, setup=None)

    def hour_closed(self, ctx, hour, new_key):
        s, p = ctx.state, self.params
        s["hours"] = (s["hours"] + [hour])[-p["swing_hours"]:]
        hs = s["hours"]
        if len(hs) < 2 or hour[0] != hs[-2][0] + 1 or new_key != hour[0] + 1:
            return  # need consecutive hours (data gap = no setup)
        prev, (_, o, h, l, c) = hs[-2], hour
        if len(hs) == p["swing_hours"]:
            if l < prev[3] and c > prev[2] and l <= min(x[3] for x in hs):
                s["setup"] = dict(bias=1, key=new_key, ob_hi=h, ob_lo=l, armed=False, ordered=False)
            elif h > prev[2] and c < prev[3] and h >= max(x[2] for x in hs):
                s["setup"] = dict(bias=-1, key=new_key, ob_hi=h, ob_lo=l, armed=False, ordered=False)

    def on_bar(self, ctx):
        s, p, bar = ctx.state, self.params, ctx.current_bar
        key, cur = bar.timestamp // HOUR, s["cur"]
        if cur is None or cur[0] != key:
            if cur:
                self.hour_closed(ctx, cur, key)
            cur = s["cur"] = [key, bar.open, bar.high, bar.low, bar.close]
            if s["setup"] and s["setup"]["key"] == key:
                s["setup"]["open"] = bar.open
        else:
            cur[2], cur[3], cur[4] = max(cur[2], bar.high), min(cur[3], bar.low), bar.close
        st = s["setup"]
        if not st:
            return
        b = st["bias"]
        if key - st["key"] >= p["hold_hours"] or (b > 0 and bar.close < st["ob_lo"]) or (b < 0 and bar.close > st["ob_hi"]):
            ctx.close_position(reason="time_or_invalidated")
            s["setup"] = None
            return
        atr, n = ctx.atr(p["atr_len"]), bar.index
        if st["ordered"] or key != st["key"] or not atr or n < 2:
            return
        if (b > 0 and bar.low < st["open"]) or (b < 0 and bar.high > st["open"]):
            st["armed"] = True  # price retraced through the hour open: discount (long) / premium (short)
        if not st["armed"]:
            return
        o, h, l, c = ctx.open, ctx.high, ctx.low, ctx.close
        body = (c[n - 1] - o[n - 1]) * b  # displacement candle must go WITH the bias
        gap = (l[n] - h[n - 2]) if b > 0 else (l[n - 2] - h[n])
        if body < p["disp_atr_mult"] * atr or gap < p["fvg_min_atr"] * atr:
            return
        entry = (l[n] + h[n - 2]) / 2 if b > 0 else (h[n] + l[n - 2]) / 2
        stop = cur[3] - p["sl_buffer_atr"] * atr if b > 0 else cur[2] + p["sl_buffer_atr"] * atr
        risk = abs(entry - stop)
        if risk < p["min_risk_atr"] * atr or risk > p["max_risk_atr"] * atr or (b > 0 and stop >= entry) or (b < 0 and stop <= entry):
            return
        st["ordered"] = True
        (ctx.buy if b > 0 else ctx.sell)(stop=stop, take_profit=entry + b * risk * p["rr"], limit=entry, expire_bars=p["entry_valid_bars"], tag="obar_long" if b > 0 else "obar_short")
