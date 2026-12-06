"""Performance analytics. One source of truth: trades (net of fees/slippage/funding) and the per-candle equity curve from the same run.
Invariant (tested): final equity = initial capital + sum(trade net P&L); gross - slippage - fees - funding = net."""
from __future__ import annotations

import math
import random
from collections import defaultdict
from datetime import datetime, timezone

from .types import Config

DAY = 86_400_000
RUIN_ASSUMPTIONS = ("Bootstrap of this run's own trade R-multiples (seeded, 5000 paths, resampled with replacement and assumed independent), same risk per trade as the run, "
                    "ruin = equity below 50% of initial capital. A small or regime-specific sample makes this an optimistic lower bound, not a forecast.")


def drawdown_series(equity: list[float]) -> list[float]:
    """Drawdown from running peak, as a non-positive fraction (-0.1 = 10% below peak)."""
    out, peak = [], -math.inf
    for e in equity:
        peak = max(peak, e)
        out.append(e / peak - 1 if peak > 0 else 0.0)
    return out


def max_drawdown(equity: list[float]) -> tuple[float, float]:
    """(absolute, fraction) of the worst peak-to-trough fall."""
    peak, worst_abs, worst_pct = -math.inf, 0.0, 0.0
    for e in equity:
        peak = max(peak, e)
        if peak - e > worst_abs:
            worst_abs, worst_pct = peak - e, (peak - e) / peak
    return worst_abs, worst_pct


def _streak(flags: list[bool]) -> int:
    best = cur = 0
    for f in flags:
        cur = cur + 1 if f else 0
        best = max(best, cur)
    return best


def daily_returns(curve: list[list[float]]) -> list[float]:
    """Close-to-close equity returns on UTC days (last equity of each day)."""
    last: dict[int, float] = {}
    for t, e in curve:
        last[int(t) // DAY] = e
    days = sorted(last)
    return [last[b] / last[a] - 1 for a, b in zip(days, days[1:]) if last[a] > 0]


def sharpe_sortino(rets: list[float]) -> tuple[float | None, float | None]:
    """Annualised with sqrt(365) (crypto trades every day), risk-free 0. None when fewer than 3 daily observations."""
    if len(rets) < 3:
        return None, None
    m = sum(rets) / len(rets)
    sd = math.sqrt(sum((r - m) ** 2 for r in rets) / (len(rets) - 1))
    dd = math.sqrt(sum(min(r, 0) ** 2 for r in rets) / len(rets))
    k = math.sqrt(365)
    return (m / sd * k if sd > 0 else None), (m / dd * k if dd > 0 else None)


def risk_of_ruin(r_multiples: list[float], risk_pct: float, paths: int = 5000, ruin_at: float = 0.5, seed: int = 1) -> float | None:
    if len(r_multiples) < 30:
        return None
    rnd, n, ruined = random.Random(seed), len(r_multiples), 0
    f = risk_pct / 100
    for _ in range(paths):
        eq = 1.0
        for _ in range(n):
            eq *= 1 + f * rnd.choice(r_multiples)
            if eq <= ruin_at:
                ruined += 1
                break
    return ruined / paths


def group_stats(trades: list[dict]) -> dict:
    n = len(trades)
    wins = [t["net_pnl"] for t in trades if t["net_pnl"] > 0]
    losses = [t["net_pnl"] for t in trades if t["net_pnl"] < 0]
    gl = -sum(losses)
    return {"trades": n, "net_pnl": sum(t["net_pnl"] for t in trades), "win_rate": len(wins) / n if n else None,
            "profit_factor": sum(wins) / gl if gl > 0 else None, "expectancy": sum(t["net_pnl"] for t in trades) / n if n else None,
            "fees": sum(t["fees"] for t in trades)}


def _utc(ms: int, fmt: str) -> str:
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc).strftime(fmt)


def compute(trades: list[dict], curve: list[list[float]], cfg: Config, tf_ms: int, warnings: list[str] | None = None, topups: float = 0.0) -> dict:
    init = cfg.initial_capital
    invested = init + topups  # blow-up reloads are money put in: returns are measured against everything deposited
    eq = [init] + [e for _, e in curve]
    final = eq[-1]
    net = sum(t["net_pnl"] for t in trades)
    wins = [t for t in trades if t["net_pnl"] > 0]
    losses = [t for t in trades if t["net_pnl"] < 0]
    gp, gl = sum(t["net_pnl"] for t in wins), -sum(t["net_pnl"] for t in losses)
    dd_abs, dd_pct = max_drawdown(eq)
    sharpe, sortino = sharpe_sortino(daily_returns(curve))
    n = len(trades)
    avg_win, avg_loss = (gp / len(wins) if wins else 0.0), (-gl / len(losses) if losses else 0.0)
    rs = [t["r_multiple"] for t in trades]
    flags = [t["net_pnl"] > 0 for t in trades]
    month_pnl: dict[str, float] = defaultdict(float)
    day_pnl: dict[str, float] = defaultdict(float)
    for t in trades:
        month_pnl[_utc(t["exit_t"], "%Y-%m")] += t["net_pnl"]
        day_pnl[_utc(t["exit_t"], "%Y-%m-%d")] += t["net_pnl"]
    monthly, bal = [], init  # return of each month relative to equity at the month's start
    for m in sorted(month_pnl):
        monthly.append({"month": m, "pnl": month_pnl[m], "return_pct": month_pnl[m] / bal * 100 if bal else 0.0})
        bal += month_pnl[m]
    hist: dict[float, int] = defaultdict(int)
    for r in rs:
        hist[max(-3.0, min(5.0, math.floor(r * 2) / 2))] += 1  # 0.5R bins, tails clamped to [-3R, +5R]
    by_session = {s: group_stats([t for t in trades if t["session"] == s]) for s in sorted({t["session"] for t in trades})}
    pf = gp / gl if gl > 0 else None
    return {
        "profitability": {"initial_capital": init, "topups": topups, "final_equity": final, "net_profit": net, "net_profit_pct": net / invested * 100, "gross_profit": gp, "gross_loss": -gl,
                          "profit_factor": pf, "roi_pct": (final / invested - 1) * 100},
        "trading": {"total_trades": n, "winning_trades": len(wins), "losing_trades": len(losses), "win_rate": len(wins) / n if n else None,
                    "avg_win": avg_win, "avg_loss": avg_loss, "expectancy": net / n if n else None, "avg_r": sum(rs) / n if n else None,
                    "avg_rr_realized": avg_win / abs(avg_loss) if avg_loss else None, "largest_win": max((t["net_pnl"] for t in trades), default=0.0),
                    "largest_loss": min((t["net_pnl"] for t in trades), default=0.0),
                    "avg_holding_minutes": sum(t["exit_t"] - t["entry_t"] for t in trades) / n / 60_000 if n else None},
        "risk": {"max_drawdown": dd_abs, "max_drawdown_pct": dd_pct * 100, "max_consecutive_wins": _streak(flags), "max_consecutive_losses": _streak([not f for f in flags]),
                 "sharpe": sharpe, "sortino": sortino, "recovery_factor": net / dd_abs if dd_abs > 0 else None,
                 "risk_of_ruin": risk_of_ruin(rs, cfg.risk_pct), "risk_of_ruin_assumptions": RUIN_ASSUMPTIONS,
                 "sharpe_note": "daily UTC equity returns, annualised sqrt(365), risk-free 0; null under 3 days"},
        "costs": {"commissions": sum(t["fees"] for t in trades), "slippage": sum(t["slippage"] for t in trades), "funding": sum(t["funding"] for t in trades),
                  "gross_pnl_before_costs": sum(t["gross_pnl"] for t in trades), "net_pnl_after_costs": net},
        "by_side": {s: group_stats([t for t in trades if t["side"] == s]) for s in ("long", "short")},
        "by_session": by_session,
        "monthly": monthly, "daily": [{"day": d, "pnl": v} for d, v in sorted(day_pnl.items())],
        "r_histogram": [{"r": k, "count": v} for k, v in sorted(hist.items())],
        "execution": {"ambiguous_trades": sum(1 for t in trades if t["ambiguous"]), "ambiguous_assumed_stop_first": sum(1 for t in trades if t["ambiguity"] == "assumed_stop_first"),
                      "ambiguous_resolved_lower_tf": sum(1 for t in trades if t["ambiguity"].startswith("resolved"))},
        "warnings": warnings or [],
    }


def downsample(curve: list[list[float]], limit: int = 1500) -> dict:
    """Chart-sized equity + drawdown series. Drawdown is computed on the FULL curve first and each bucket keeps its worst value, so the plot never hides the max drawdown."""
    eq, dd = [e for _, e in curve], drawdown_series([e for _, e in curve])
    step = max(1, math.ceil(len(curve) / limit))
    out = {"t": [], "equity": [], "drawdown_pct": []}
    for i in range(0, len(curve), step):
        j = min(i + step, len(curve))
        out["t"].append(curve[j - 1][0])
        out["equity"].append(eq[j - 1])
        out["drawdown_pct"].append(min(dd[i:j]) * 100)
    return out
