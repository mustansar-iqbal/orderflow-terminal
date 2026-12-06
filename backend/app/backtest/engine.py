"""Candle-by-candle execution simulator.

Contract (look-ahead safety): a decision made on the CLOSE of candle i becomes an order that can first fill during candle i+1
(market = open of i+1, limit = first touch in i+1 or later). The strategy only ever receives closed candles, one at a time.

Intrabar order is unknowable from OHLC. Rules:
  * stop already crossed at the open -> fills at the open (gap), certain.
  * stop AND a target both reachable inside one candle -> AMBIGUOUS. Resolved with lower-timeframe candles when a complete set exists
    for that candle, otherwise stop first (conservative). Either way the trade is flagged `ambiguous`.
  * a limit entry fills mid-candle, so targets on that same candle are ignored (price may have visited them BEFORE the fill); the stop is honoured.
Accounting: balance = realized cash after fees/funding; equity = balance + unrealized at each candle close. Sizing uses balance.
Net P&L = gross(ideal prices) - slippage - fees - funding, per trade and in total.
"""
from __future__ import annotations

from bisect import bisect_left
from dataclasses import dataclass, field
from typing import Callable

from .sessions import broad_session
from .strategies.base import Ctx, PositionView, Strategy, floor_step
from .types import Candle, Close, Config, Entry, MoveStop, MoveTarget

EPS = 1e-12


class Cancelled(Exception):
    pass


@dataclass(slots=True)
class _Order:
    e: Entry
    age: int = 0


@dataclass(slots=True)
class _Pos:
    id: int
    e: Entry
    d: int  # +1 long, -1 short
    entry_i: int
    entry_t: int
    entry_ref: float
    entry_fill: float
    qty0: float
    qty: float
    stop: float
    stop0: float
    liq: float
    risk_amount: float
    targets: list  # [price, qty|None(rest), reason], favourable order
    fees: float = 0.0
    slip: float = 0.0
    funding: float = 0.0
    bal_before: float = 0.0
    pnl_fill: float = 0.0
    exit_notional: float = 0.0
    exit_qty: float = 0.0
    ambiguity: str = ""
    moved: bool = False
    closed: bool = False

    def eff_stop(self) -> tuple[float, str]:
        liq_first = self.liq > self.stop if self.d > 0 else self.liq < self.stop
        return (self.liq, "liquidation") if liq_first else (self.stop, "stop_loss_moved" if self.moved else "stop_loss")


@dataclass
class Result:
    trades: list[dict] = field(default_factory=list)
    equity: list[list[float]] = field(default_factory=list)  # [t, equity] per closed candle
    stats: dict = field(default_factory=dict)
    logs: list[str] = field(default_factory=list)


class Engine:
    def __init__(self, candles: list[Candle], strategy: Strategy, cfg: Config, tf_ms: int, funding: list[tuple[int, float]] | None = None,
                 sub_candles: list[Candle] | None = None, sub_tf_ms: int | None = None,
                 progress: Callable[[int, int], None] | None = None, should_cancel: Callable[[], bool] | None = None):
        self.c, self.s, self.cfg, self.tf = candles, strategy, cfg, tf_ms
        self.funding = sorted(funding or [])
        self.fund_ts = [t for t, _ in self.funding]
        self.progress, self.should_cancel = progress, should_cancel
        self.subs: dict[int, list[Candle]] = {}
        if sub_candles and sub_tf_ms and tf_ms % sub_tf_ms == 0:
            for sb in sub_candles:
                self.subs.setdefault(sb.t - sb.t % tf_ms, []).append(sb)
            n = tf_ms // sub_tf_ms
            self.subs = {t: v for t, v in self.subs.items() if len(v) == n}  # incomplete set = unusable, never patched
        self.sub_tf = sub_tf_ms
        self.balance = cfg.initial_capital
        self.pos: list[_Pos] = []
        self.orders: list[_Order] = []
        self.queue: list = []  # actions produced at the previous close
        self.res = Result()
        self.n_id = 0
        self._opened: list[dict] = []
        self._ntr = 0
        self.st = {"gaps": 0, "skipped_signals": 0, "rejected_orders": 0, "expired_orders": 0, "magnifier_resolved": 0, "ambiguous_assumed": 0, "blowups": 0, "topups_total": 0.0}
        self.halted = False

    # ---- accounting helpers -------------------------------------------------
    def _fee(self, px: float, qty: float) -> float:
        return px * qty * self.cfg.commission_pct / 100

    def _slip(self) -> float:
        return self.cfg.slippage_ticks * self.cfg.tick_size

    def _ctx(self, price: float) -> Ctx:
        views = tuple(PositionView("long" if p.d > 0 else "short", p.entry_fill, p.stop, p.qty, next((t[0] for t in p.targets if t[2] == "take_profit"), None)) for p in self.pos)
        return Ctx(self.balance, views, len(self.orders), self.cfg)

    def _log(self, msg: str) -> None:
        if len(self.res.logs) < 500:
            self.res.logs.append(msg)

    # ---- position lifecycle -------------------------------------------------
    def _open(self, e: Entry, i: int, t: int, ref: float, market: bool) -> _Pos | None:
        cfg, d = self.cfg, 1 if e.side == "long" else -1
        if self.halted:
            self.st["rejected_orders"] += 1
            return None
        fill = ref + d * self._slip() if market else ref  # limit fills: no slippage (resting order)
        if (d > 0 and fill <= e.stop) or (d < 0 and fill >= e.stop):
            self.st["rejected_orders"] += 1
            self._log(f"{t}: rejected {e.side} {e.tag}: fill {fill} not beyond stop {e.stop}")
            return None
        used = sum(p.qty * p.entry_fill for p in self.pos)
        cap_exposure = max(0.0, self.balance * cfg.leverage * cfg.max_exposure_pct / 100 - used)
        free_margin = self.balance - sum(p.qty * p.entry_fill / cfg.leverage for p in self.pos)
        cap_margin = max(0.0, free_margin * cfg.leverage / (1 + cfg.leverage * cfg.commission_pct / 100))  # entry fee must fit too
        qty = min(self.s.size_for(e, fill, self._ctx(fill)), cap_exposure / fill, cap_margin / fill)
        qty = floor_step(qty, cfg.qty_step)
        if qty < cfg.qty_step or qty * fill < cfg.min_notional:
            self.st["rejected_orders"] += 1
            self._log(f"{t}: rejected {e.side} {e.tag}: size {qty} below minimum / margin")
            return None
        self.n_id += 1
        liq = fill * (1 - 1 / cfg.leverage + cfg.maint_margin_pct / 100) if d > 0 else fill * (1 + 1 / cfg.leverage - cfg.maint_margin_pct / 100)
        targets, left = [], qty
        for price, frac in sorted(e.partials, key=lambda x: x[0] * d):
            q = floor_step(qty * frac, cfg.qty_step)
            if q >= cfg.qty_step and left - q >= cfg.qty_step:
                targets.append([price, q, "partial"])
                left -= q
        if e.take_profit is not None:
            targets.append([e.take_profit, None, "take_profit"])
        p = _Pos(self.n_id, e, d, i, t, ref, fill, qty, qty, e.stop, e.stop, liq, qty * abs(ref - e.stop), targets)
        p.fees = self._fee(fill, qty)
        p.slip = abs(fill - ref) * qty
        p.bal_before = self.balance
        self.balance -= p.fees
        self.pos.append(p)
        self._opened.append({"id": p.id, "side": e.side, "t": t, "price": fill, "qty": qty, "stop": e.stop, "take_profit": e.take_profit, "tag": e.tag})
        return p

    def _exit(self, p: _Pos, qty: float | None, ref: float, fill: float, t: int, reason: str) -> None:
        qty = p.qty if qty is None or qty >= p.qty - EPS else qty
        fee = self._fee(fill, qty)
        pnl = (fill - p.entry_fill) * qty * p.d
        if reason == "liquidation":  # isolated: the exchange keeps the whole remaining margin (liquidation fee + insurance fund), so the position loses all its margin
            fee = max(fee, qty * p.entry_fill / self.cfg.leverage + pnl)
        self.balance += pnl - fee
        p.pnl_fill += pnl
        p.fees += fee
        p.slip += abs(fill - ref) * qty
        p.exit_notional += fill * qty
        p.exit_qty += qty
        p.qty -= qty
        if p.qty <= EPS:
            p.closed = True
            self.pos.remove(p)
            if reason == "liquidation" and self.balance < 0:  # isolated margin: slippage past the liq price can't cost more than the account holds
                p.pnl_fill -= self.balance
                self.balance = 0.0
            self._record(p, t, reason)
            self._check_blowup(t, fill)

    def _check_blowup(self, t: int, px: float) -> None:
        """Account can't fund a minimum position any more: stop, or deposit `reload_capital` and carry on (every deposit is counted)."""
        cfg = self.cfg
        if self.pos or (self.balance > 0 and self.balance * cfg.leverage >= max(cfg.min_notional, cfg.qty_step * px)):
            return
        self.st["blowups"] += 1
        if cfg.reload_capital > 0:
            self.balance += cfg.reload_capital
            self.st["topups_total"] += cfg.reload_capital
            self._log(f"{t}: ACCOUNT BLOWN (#{self.st['blowups']}), deposited {cfg.reload_capital}")
        else:
            self.halted = True
            self._log(f"{t}: ACCOUNT BLOWN, trading stopped (set reload_capital > 0 to keep going)")

    def _record(self, p: _Pos, t: int, reason: str) -> None:
        exit_px = p.exit_notional / p.exit_qty
        net = p.pnl_fill - p.fees - p.funding
        self.res.trades.append({
            "id": p.id, "side": p.e.side, "entry_t": p.entry_t, "exit_t": t, "entry_price": p.entry_fill, "exit_price": exit_px,
            "stop": p.stop0, "take_profit": p.e.take_profit, "qty": p.qty0, "notional": p.qty0 * p.entry_fill,
            "gross_pnl": net + p.fees + p.slip + p.funding, "fees": p.fees, "slippage": p.slip, "funding": p.funding, "net_pnl": net,
            "r_multiple": net / p.risk_amount if p.risk_amount > 0 else 0.0, "risk_amount": p.risk_amount, "exit_reason": reason,
            "ambiguous": bool(p.ambiguity), "ambiguity": p.ambiguity, "session": broad_session(p.entry_t),
            "bars_held": max(0, (t - p.entry_t) // self.tf), "tag": p.e.tag, "meta": p.e.meta, "entry_ref": p.entry_ref,
            "balance_before": p.bal_before, "balance_after": self.balance,
        })

    def _stop_fill(self, p: _Pos, b: Candle, px: float) -> float:
        # stop-market: gap through the stop fills at the open, then adverse slippage
        return (min(px, b.o) if p.d > 0 else max(px, b.o)) - p.d * self._slip()

    def _apply_bar(self, p: _Pos, b: Candle, subs: list[Candle] | None, skip_tp: bool = False) -> None:
        """Run position `p` through one (sub-)candle: stops, targets, liquidation. Mutates p and the account."""
        d = p.d
        sp, sreason = p.eff_stop()
        touched = b.l <= sp if d > 0 else b.h >= sp
        if touched and ((b.o <= sp) if d > 0 else (b.o >= sp)):  # gapped through the stop: certain
            self._exit(p, None, sp, self._stop_fill(p, b, sp), b.t, sreason)
            return
        hits = [] if skip_tp else [tg for tg in p.targets if (b.h >= tg[0] if d > 0 else b.l <= tg[0])]
        for tg in [x for x in hits if (b.o >= x[0] if d > 0 else b.o <= x[0])]:  # gapped through a target: fills at the open, certain
            self._fill_target(p, tg, b, max(tg[0], b.o) if d > 0 else min(tg[0], b.o))
            hits.remove(tg)
            if p.closed:
                return
        if touched and hits:  # stop and a target both inside this candle: order unknown
            if subs and self.sub_tf:
                p.ambiguity = f"resolved_with_{self.sub_tf // 60000}m_candles"
                self.st["magnifier_resolved"] += 1
                for sb in subs:
                    self._apply_bar(p, sb, None)
                    if p.closed:
                        return
                return
            p.ambiguity = "assumed_stop_first"
            self.st["ambiguous_assumed"] += 1
            hits = []
        if touched:
            self._exit(p, None, sp, self._stop_fill(p, b, sp), b.t, sreason)
            return
        for tg in hits:
            self._fill_target(p, tg, b, tg[0])
            if p.closed:
                return

    def _fill_target(self, p: _Pos, tg: list, b: Candle, px: float) -> None:
        if tg in p.targets:
            p.targets.remove(tg)
        self._exit(p, tg[1], tg[0], px, b.t, tg[2])  # resting limit: no slippage

    def _limit_fill(self, e: Entry, b: Candle) -> float | None:
        pen = self.cfg.limit_penetration_ticks * self.cfg.tick_size
        if e.side == "long":
            return b.o if b.o <= e.limit else (e.limit if b.l <= e.limit - pen else None)
        return b.o if b.o >= e.limit else (e.limit if b.h >= e.limit + pen else None)

    # ---- per-candle steps ---------------------------------------------------
    def _funding(self, i: int, b: Candle) -> None:
        lo, hi = bisect_left(self.fund_ts, b.t), bisect_left(self.fund_ts, b.t + self.tf)
        for ts, rate in self.funding[lo:hi]:
            for p in self.pos:
                if p.entry_i < i:  # opened in an earlier candle: held through the funding instant
                    cost = p.d * p.qty * b.o * rate  # candle open as the mark-price proxy
                    p.funding += cost
                    self.balance -= cost

    def _activate(self, i: int, b: Candle) -> None:
        subs = self.subs.get(b.t)
        for a in self.queue:  # closes / stop moves first, so a reversal exits before it re-enters
            if isinstance(a, Close):
                for p in [p for p in self.pos if a.side in (None, "long" if p.d > 0 else "short")]:
                    self._exit(p, None, b.o, b.o - p.d * self._slip(), b.t, a.reason)
            elif isinstance(a, MoveStop):
                for p in self.pos:
                    if a.side in (None, "long" if p.d > 0 else "short"):
                        p.stop, p.moved = a.price, True
            elif isinstance(a, MoveTarget):
                for p in self.pos:
                    if a.side in (None, "long" if p.d > 0 else "short"):
                        p.targets = [t for t in p.targets if t[2] != "take_profit"] + [[a.price, None, "take_profit"]]
        for p in list(self.pos):  # positions carried from earlier candles run through this candle
            self._apply_bar(p, b, subs)
        for a in [a for a in self.queue if isinstance(a, Entry) and a.limit is None]:
            if (p := self._open(a, i, b.t, b.o, True)):
                self._apply_bar(p, b, subs)
        keep = []
        for o in self.orders:
            fill_bar = fill_px = None
            for sb in (subs or [b]):
                if (fill_px := self._limit_fill(o.e, sb)) is not None:
                    fill_bar = sb
                    break
            if fill_px is None:
                o.age += 1
                if o.age >= o.e.expire_bars:
                    self.st["expired_orders"] += 1
                else:
                    keep.append(o)
                continue
            if (p := self._open(o.e, i, fill_bar.t, fill_px, False)):
                self._apply_bar(p, fill_bar, None, skip_tp=True)  # targets on the fill candle may precede the fill
                for sb in (subs[subs.index(fill_bar) + 1:] if subs else []):
                    if p.closed:
                        break
                    self._apply_bar(p, sb, None)
        self.orders = keep

    def _enqueue(self, actions: list) -> None:
        cfg, new_orders, closing = self.cfg, [], 0
        self.queue = [a for a in actions if isinstance(a, (Close, MoveStop, MoveTarget))]
        for a in self.queue:
            if isinstance(a, Close):
                closing += len([p for p in self.pos if a.side in (None, "long" if p.d > 0 else "short")])
        for a in [a for a in actions if isinstance(a, Entry)]:
            if (a.side == "long" and not cfg.allow_long) or (a.side == "short" and not cfg.allow_short) \
               or len(self.pos) - closing + len(self.orders) + len(new_orders) >= cfg.max_concurrent:
                self.st["skipped_signals"] += 1
                continue
            if (a.side == "long" and a.stop >= (a.limit or float("inf"))) or (a.side == "short" and a.stop <= (a.limit or 0)):
                self.st["rejected_orders"] += 1
                self._log(f"rejected {a.side} {a.tag}: stop {a.stop} on the wrong side of limit {a.limit}")
                continue
            new_orders.append(a)
        self.queue += [a for a in new_orders if a.limit is None]
        self.orders += [_Order(a) for a in new_orders if a.limit is not None]

    def run(self) -> Result:
        c, n = self.c, len(self.c)
        for i, b in enumerate(c):
            if i % 500 == 0:
                if self.should_cancel and self.should_cancel():
                    raise Cancelled()
                if self.progress:
                    self.progress(i, n)
            if i and b.t - c[i - 1].t != self.tf:
                if b.t - c[i - 1].t < self.tf:
                    raise ValueError(f"candles not strictly increasing/aligned at {b.t}")
                self.st["gaps"] += 1  # missing candles: nothing is fabricated; pending orders and strategy state cannot be trusted across the hole
                self._log(f"{b.t}: gap of {(b.t - c[i - 1].t) // self.tf - 1} candle(s); pending orders cancelled, strategy reset")
                self.orders, self.queue = [], [a for a in self.queue if isinstance(a, (Close, MoveStop, MoveTarget))]
                self.s.reset()
            self._funding(i, b)
            self._activate(i, b)
            self.queue = []
            eq = self.balance + sum((b.c - p.entry_fill) * p.qty * p.d for p in self.pos)
            self.res.equity.append([b.t, eq])
            self.s.on_events(self._opened, self.res.trades[self._ntr:])
            self._opened, self._ntr = [], len(self.res.trades)
            self._enqueue(self.s.on_candle(b, self._ctx(b.c)))
        if self.pos:  # no look-ahead into unseen data: close at the final close, still paying slippage
            last = c[-1]
            for p in list(self.pos):
                self._exit(p, None, last.c, last.c - p.d * self._slip(), last.t, "end_of_data")
            self.res.equity[-1][1] = self.balance
        if self.progress:
            self.progress(n, n)
        self.res.stats = {**self.st, "candles": n, "funding_events": len(self.funding), "magnifier_candles": len(self.subs)}
        return self.res


def run_backtest(candles: list[Candle], strategy: Strategy, cfg: Config, tf_ms: int, **kw) -> Result:
    """Deterministic: same candles + params + config -> identical Result."""
    strategy.reset()
    return Engine(candles, strategy, cfg, tf_ms, **kw).run()
