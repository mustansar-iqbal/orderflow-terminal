"""Supertrend flip signals (port of the TradingView "Supertrend V2.4" script, experiments C/D): fixed ATR stop + R:R target, one position at a time.
`reverse` trades the flip against its colour (buy flip -> short, sell flip -> long). Leverage and liquidation come from the shared engine Config, not from here.
Decision on the close of the flip candle, fill at the next open (the TradingView script fills at that close, so expect slightly different entries)."""
from __future__ import annotations

from ..indicators import ATR, SMA
from ..types import Entry
from .base import Ctx, Strategy, param


class SupertrendReversal(Strategy):
    id, name = "supertrend_rev", "Supertrend flip (reversible)"
    description = "Supertrend (hlcc4 source) flip signals with ATR stop and fixed R:R target. 'Reverse' takes the opposite side of each flip. Size = equity x allocation% x leverage."
    schema = [
        param("atr_len", "ATR period", "int", 4, 1, 100),
        param("factor", "ATR multiplier", "float", 2.0, 0.1, 10),
        param("change_atr", "ATR = Wilder RMA (off: SMA of TR)", "bool", True),
        param("reverse", "Reverse signals", "bool", True),
        param("sl_atr_mult", "SL = ATR x", "float", 3.0, 0.1, 10),
        param("rr", "Risk/reward", "float", 3.0, 0.5, 10),
        param("allocation", "Capital allocation (%)", "float", 100.0, 1, 100),
    ]

    def reset(self) -> None:
        n = self.p["atr_len"]
        self.rma, self.sma, self.pc, self.up, self.dn, self.trend = ATR(n), SMA(n), None, None, None, 1

    def on_candle(self, bar, ctx: Ctx) -> list:
        pc, p = self.pc, self.p
        tr = bar.h - bar.l if pc is None else max(bar.h - bar.l, abs(bar.h - pc), abs(bar.l - pc))
        rma = self.rma.update(bar.h, bar.l, bar.c)
        atr = rma if p["change_atr"] else self.sma.update(tr)
        self.pc = bar.c
        if atr is None:
            return []
        src = (bar.h + bar.l + 2 * bar.c) / 4
        up, dn = src - p["factor"] * atr, src + p["factor"] * atr
        up1, dn1 = self.up if self.up is not None else up, self.dn if self.dn is not None else dn
        if pc is not None and pc > up1:
            up = max(up, up1)
        if pc is not None and pc < dn1:
            dn = min(dn, dn1)
        prev, self.up, self.dn = self.trend, up, dn
        if prev == -1 and bar.c > dn1:
            self.trend = 1
        elif prev == 1 and bar.c < up1:
            self.trend = -1
        if self.trend == prev or ctx.positions or ctx.pending_orders:
            return []
        side = "long" if (self.trend == 1) != p["reverse"] else "short"  # trend==1 is a buy flip
        d, dist = (1 if side == "long" else -1), atr * p["sl_atr_mult"]
        return [Entry(side, stop=bar.c - d * dist, take_profit=bar.c + d * dist * p["rr"], tag=f"st_{'buy' if self.trend == 1 else 'sell'}_flip")]

    def size_for(self, e, entry: float, ctx: Ctx) -> float:
        return ctx.equity * self.p["allocation"] / 100 * ctx.cfg.leverage / entry  # engine still clamps to margin (incl. entry fee) and exposure cap
