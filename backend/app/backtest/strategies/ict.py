"""ICT Silver Bullet as a sequential state machine (no stage needs to share a candle with another, each has its own validity window):

  IDLE --liquidity sweep--> SWEPT --MSS (close through the pre-sweep structure)--> MSS --displacement candle--> DISP --3-candle FVG--> limit @ 50% of FVG

* Swing highs/lows are pivots with `swing_len` lower highs / higher lows on EACH side, so a pivot is only known `swing_len` candles later (no look-ahead).
* Sweep: a closed candle trades beyond an unswept confirmed swing within `liq_lookback` (optionally must close back inside). Buy-side sweep -> SHORT bias, sell-side -> LONG.
* MSS: a close beyond the nearest opposite confirmed swing that existed BEFORE the sweep, within `mss_valid_bars` of the sweep.
* Displacement: a directional candle with body >= `disp_atr_mult` x ATR and body/range >= `disp_body_ratio`, within `disp_valid_bars` of the MSS (the MSS candle itself counts).
* FVG: candles a,b,c with b at/after the displacement and a gap between a and c (bearish: low[a] > high[c]) of at least `fvg_min_atr` x ATR, completed within `fvg_valid_bars`.
* Entry: limit at the FVG midpoint; stop beyond the sweep extreme (+ ATR buffer) = liquidity-based; target = `rr` x risk. The signal candle must open inside an enabled
  New-York-time window (London 03-04, NY AM 10-11, NY PM 14-15); at most one trade per window per day when `one_trade_per_window`.
"""
from __future__ import annotations

from datetime import datetime, timezone

from ..indicators import ATR
from ..sessions import NY, silver_bullet_window
from ..types import Candle, Entry
from .base import Ctx, Strategy, param

IDLE, SWEPT, MSS, DISP = range(4)


class IctSilverBullet(Strategy):
    id, name = "ict_silver_bullet", "ICT Silver Bullet"
    description = "Sweep of confirmed liquidity -> market structure shift -> displacement -> 3-candle FVG -> limit at 50% of the FVG, inside London / NY AM / NY PM windows."
    schema = [
        param("sessions", "Silver Bullet windows (NY time)", "multi", ["london", "ny_am", "ny_pm"], options=["london", "ny_am", "ny_pm"]),
        param("one_trade_per_window", "One trade per window per day", "bool", True),
        param("swing_len", "Swing confirmation (bars each side)", "int", 3, 1, 12),
        param("liq_lookback", "Liquidity lookback (bars)", "int", 48, 5, 500),
        param("sweep_close_back", "Sweep must close back inside", "bool", False),
        param("mss_valid_bars", "MSS validity after sweep (bars)", "int", 12, 1, 100),
        param("disp_valid_bars", "Displacement validity after MSS (bars)", "int", 3, 0, 50),
        param("disp_atr_mult", "Displacement body >= ATR x", "float", 0.8, 0.1, 5),
        param("disp_body_ratio", "Displacement body / range >=", "float", 0.6, 0.3, 1),
        param("fvg_valid_bars", "FVG validity after displacement (bars)", "int", 6, 1, 50),
        param("fvg_min_atr", "FVG minimum size (ATR x)", "float", 0.1, 0, 3),
        param("entry_valid_bars", "Limit order validity (bars)", "int", 12, 1, 100),
        param("atr_len", "ATR length", "int", 14, 2, 100),
        param("sl_buffer_atr", "Stop buffer beyond sweep (ATR x)", "float", 0.1, 0, 2),
        param("max_risk_atr", "Skip if stop farther than (ATR x)", "float", 6.0, 0.5, 30),
        param("rr", "Risk/reward", "float", 2.0, 0.5, 10),
    ]

    def reset(self) -> None:
        self.O, self.H, self.L, self.C = [], [], [], []
        self.atr = ATR(self.p["atr_len"])
        self.hi: list[list] = []  # confirmed swing highs [index, price, swept]
        self.lo: list[list] = []
        self.state, self.bias = IDLE, 0
        self.sweep_i = self.mss_i = self.disp_i = -1
        self.extreme = self.level = 0.0
        self.windows_used: set[tuple] = set()

    # ---- helpers ----
    def _pivot(self, n: int) -> None:
        k, L = n - self.p["swing_len"], self.p["swing_len"]
        if k < L:
            return
        h, l = self.H, self.L
        if all(h[k] > h[k - j] and h[k] > h[k + j] for j in range(1, L + 1)):
            self.hi.append([k, h[k], False])
        if all(l[k] < l[k - j] and l[k] < l[k + j] for j in range(1, L + 1)):
            self.lo.append([k, l[k], False])

    def _sweep(self, n: int, bar: Candle) -> None:
        p, back = self.p, self.p["sweep_close_back"]
        cutoff = n - p["liq_lookback"]
        hs = [s for s in self.hi if s[0] >= cutoff and not s[2] and bar.h > s[1] and (not back or bar.c < s[1])]
        ls = [s for s in self.lo if s[0] >= cutoff and not s[2] and bar.l < s[1] and (not back or bar.c > s[1])]
        if bool(hs) == bool(ls):  # nothing, or both sides in one candle (direction unknowable): no setup
            for s in hs + ls:
                s[2] = True
            return
        for s in hs + ls:
            s[2] = True
        bias = -1 if hs else 1  # buy-side liquidity swept -> short
        opp = [s for s in (self.lo if bias < 0 else self.hi) if s[0] < n]  # nearest opposite swing that existed before this candle
        if not opp:
            return
        self.state, self.bias, self.sweep_i = SWEPT, bias, n
        self.level = opp[-1][1]
        self.extreme = bar.h if bias < 0 else bar.l

    def _is_displacement(self, n: int) -> bool:
        body, rng, a = abs(self.C[n] - self.O[n]), self.H[n] - self.L[n], self.atr.value
        dir_ok = self.C[n] < self.O[n] if self.bias < 0 else self.C[n] > self.O[n]
        return bool(a) and dir_ok and rng > 0 and body >= self.p["disp_atr_mult"] * a and body / rng >= self.p["disp_body_ratio"]

    def _fvg(self, n: int) -> tuple[float, float] | None:
        a, c = n - 2, n
        if a < 0 or n - 1 < self.disp_i:
            return None
        lo, hi = (self.H[c], self.L[a]) if self.bias < 0 else (self.H[a], self.L[c])
        size = hi - lo
        return (lo, hi) if size > 0 and size >= self.p["fvg_min_atr"] * (self.atr.value or 0) else None

    def _clear(self) -> None:
        self.state, self.bias = IDLE, 0

    # ---- main ----
    def on_candle(self, bar: Candle, ctx: Ctx) -> list:
        p = self.p
        self.O.append(bar.o); self.H.append(bar.h); self.L.append(bar.l); self.C.append(bar.c)  # noqa: E702
        n = len(self.C) - 1
        self.atr.update(bar.h, bar.l, bar.c)
        self._pivot(n)
        if self.state == SWEPT and n - self.sweep_i > p["mss_valid_bars"]:
            self._clear()
        if self.state == MSS and n - self.mss_i > p["disp_valid_bars"]:
            self._clear()
        if self.state == DISP and n - self.disp_i > p["fvg_valid_bars"] + 1:
            self._clear()
        if self.state == IDLE:
            self._sweep(n, bar)
        if self.state == SWEPT:
            self.extreme = max(self.extreme, bar.h) if self.bias < 0 else min(self.extreme, bar.l)
            if (self.bias < 0 and bar.c < self.level) or (self.bias > 0 and bar.c > self.level):
                self.state, self.mss_i = MSS, n
        if self.state == MSS and self._is_displacement(n):
            self.state, self.disp_i = DISP, n
            return []  # the FVG needs a later candle to complete
        if self.state == DISP and n > self.disp_i:
            fvg = self._fvg(n)
            if fvg:
                out = self._signal(bar, n, fvg)
                self._clear()
                return out
        return []

    def _signal(self, bar: Candle, n: int, fvg: tuple[float, float]) -> list:
        p, a = self.p, self.atr.value or 0.0
        win = silver_bullet_window(bar.t, p["sessions"])
        day = datetime.fromtimestamp(bar.t / 1000, tz=timezone.utc).astimezone(NY).date()
        if win is None or (p["one_trade_per_window"] and (day, win) in self.windows_used):
            return []
        entry = (fvg[0] + fvg[1]) / 2
        stop = self.extreme + p["sl_buffer_atr"] * a if self.bias < 0 else self.extreme - p["sl_buffer_atr"] * a
        risk = abs(stop - entry)
        if risk <= 0 or (self.bias < 0 and stop <= entry) or (self.bias > 0 and stop >= entry) or risk > p["max_risk_atr"] * a:
            return []
        self.windows_used.add((day, win))
        return [Entry("long" if self.bias > 0 else "short", stop=stop, take_profit=entry + self.bias * risk * p["rr"], limit=entry,
                      expire_bars=p["entry_valid_bars"], tag=f"sb_{win}",
                      meta={"window": win, "sweep_extreme": self.extreme, "fvg_low": fvg[0], "fvg_high": fvg[1], "structure_level": self.level,
                            "sweep_bar": self.sweep_i, "mss_bar": self.mss_i, "disp_bar": self.disp_i})]
