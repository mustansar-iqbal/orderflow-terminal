# ICT Silver Bullet: liquidity sweep -> market structure shift (MSS) -> displacement -> 3-candle FVG -> limit at 50% of the FVG,
# only inside the London / NY AM / NY PM one-hour windows (New York time). Pivots are confirmed `swing_len` bars later (no look-ahead).
IDLE, SWEPT, MSS, DISP = 0, 1, 2, 3
WINDOWS = {"london": (3, 4), "ny_am": (10, 11), "ny_pm": (14, 15)}


class IctSilverBullet(Strategy):
    params = {"swing_len": 3, "liq_lookback": 48, "mss_valid_bars": 12, "disp_valid_bars": 3, "disp_atr_mult": 0.8, "disp_body_ratio": 0.6,
              "fvg_valid_bars": 6, "fvg_min_atr": 0.1, "entry_valid_bars": 12, "atr_len": 14, "sl_buffer_atr": 0.1, "max_risk_atr": 6.0, "rr": 2.0}

    def initialize(self, ctx):
        s = ctx.state
        s.update(hi=[], lo=[], state=IDLE, bias=0, sweep_i=-1, mss_i=-1, disp_i=-1, extreme=0.0, level=0.0, used=set())

    def window(self, bar):
        h = bar.ny_hour
        return next((n for n, (a, b) in WINDOWS.items() if a <= h < b), None)

    def on_bar(self, ctx):
        p, s, bar = self.params, ctx.state, ctx.current_bar
        n, atr = bar.index, ctx.atr(p["atr_len"])
        o, h, l, c = ctx.open, ctx.high, ctx.low, ctx.close
        k, L = n - p["swing_len"], p["swing_len"]
        if k >= L:  # pivot at k is only known now
            if all(h[k] > h[k - j] and h[k] > h[k + j] for j in range(1, L + 1)):
                s["hi"].append([k, h[k], False])
            if all(l[k] < l[k - j] and l[k] < l[k + j] for j in range(1, L + 1)):
                s["lo"].append([k, l[k], False])
        st = s["state"]
        if (st == SWEPT and n - s["sweep_i"] > p["mss_valid_bars"]) or (st == MSS and n - s["mss_i"] > p["disp_valid_bars"]) \
                or (st == DISP and n - s["disp_i"] > p["fvg_valid_bars"] + 1):
            st = s["state"] = IDLE
        if st == IDLE:
            hs = [x for x in s["hi"] if x[0] >= n - p["liq_lookback"] and not x[2] and bar.high > x[1]]
            ls = [x for x in s["lo"] if x[0] >= n - p["liq_lookback"] and not x[2] and bar.low < x[1]]
            for x in hs + ls:
                x[2] = True
            if bool(hs) != bool(ls):  # exactly one side swept (both in one candle = direction unknowable: skip)
                bias = -1 if hs else 1
                opp = [x for x in (s["lo"] if bias < 0 else s["hi"]) if x[0] < n]
                if opp:
                    s.update(state=SWEPT, bias=bias, sweep_i=n, level=opp[-1][1], extreme=bar.high if bias < 0 else bar.low)
                    st = SWEPT
        bias = s["bias"]
        if st == SWEPT:
            s["extreme"] = max(s["extreme"], bar.high) if bias < 0 else min(s["extreme"], bar.low)
            if (bias < 0 and bar.close < s["level"]) or (bias > 0 and bar.close > s["level"]):
                st = s["state"] = MSS
                s["mss_i"] = n
        if st == MSS and atr:
            body, rng = abs(bar.close - bar.open), bar.high - bar.low
            right_way = bar.close < bar.open if bias < 0 else bar.close > bar.open
            if right_way and rng > 0 and body >= p["disp_atr_mult"] * atr and body / rng >= p["disp_body_ratio"]:
                s["state"], s["disp_i"] = DISP, n
                return  # the FVG needs a later candle to complete
        if st == DISP and n > s["disp_i"] and n >= 2 and atr:
            lo, hi = (h[n], l[n - 2]) if bias < 0 else (h[n - 2], l[n])
            if hi - lo > 0 and hi - lo >= p["fvg_min_atr"] * atr:
                self.signal(ctx, bar, atr, lo, hi)
                s["state"], s["bias"] = IDLE, 0

    def signal(self, ctx, bar, atr, lo, hi):
        p, s = self.params, ctx.state
        win = self.window(bar)
        key = (bar.ny_date, win)
        if win is None or key in s["used"]:
            return
        entry, bias = (lo + hi) / 2, s["bias"]
        stop = s["extreme"] + p["sl_buffer_atr"] * atr if bias < 0 else s["extreme"] - p["sl_buffer_atr"] * atr
        risk = abs(stop - entry)
        if risk <= 0 or (bias < 0 and stop <= entry) or (bias > 0 and stop >= entry) or risk > p["max_risk_atr"] * atr:
            return
        s["used"].add(key)
        tp = entry + bias * risk * p["rr"]
        order = ctx.buy if bias > 0 else ctx.sell
        order(stop=stop, take_profit=tp, limit=entry, expire_bars=p["entry_valid_bars"], tag="sb_" + win)
