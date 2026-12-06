"""Controlled parameter optimisation: costs included (same engine), drawdown-penalised score, minimum trade count, train/test split with
out-of-sample validation, and rolling walk-forward. It only REPORTS; nothing is ever applied to a strategy automatically."""
from __future__ import annotations

import itertools
import statistics
from typing import Callable

from .engine import Cancelled, run_backtest
from .metrics import compute
from .strategies import make
from .types import Candle, Config

MAX_COMBOS = 150


def combos(base: dict, grid: dict[str, list]) -> list[dict]:
    if not grid:
        raise ValueError("grid is empty")
    keys = sorted(grid)
    out = [{**base, **dict(zip(keys, vals))} for vals in itertools.product(*[grid[k] for k in keys])]
    if len(out) > MAX_COMBOS:
        raise ValueError(f"{len(out)} combinations exceeds the limit of {MAX_COMBOS}: more tries = more overfitting; narrow the grid")
    return out


def score(summary: dict, min_trades: int, dd_penalty: float) -> float | None:
    """Net return (after fees/slippage/funding) minus a drawdown penalty. Below the minimum trade count the result is not scored at all, never ranked on luck."""
    if summary["trades"] < min_trades:
        return None
    return summary["net_profit_pct"] - dd_penalty * summary["max_drawdown_pct"]


def evaluate(candles: list[Candle], funding: list, sid: str, params: dict, cfg: Config, tf: int, min_trades: int, dd_penalty: float) -> dict:
    res = run_backtest(candles, make(sid, params), cfg, tf, funding=[f for f in funding if candles and candles[0].t <= f[0] <= candles[-1].t])
    m = compute(res.trades, res.equity, cfg, tf)
    s = {"trades": m["trading"]["total_trades"], "net_profit_pct": m["profitability"]["net_profit_pct"], "max_drawdown_pct": m["risk"]["max_drawdown_pct"],
         "profit_factor": m["profitability"]["profit_factor"], "win_rate": m["trading"]["win_rate"], "expectancy": m["trading"]["expectancy"], "sharpe": m["risk"]["sharpe"]}
    s["score"] = score(s, min_trades, dd_penalty)
    return s


def _best(rows: list[dict]) -> dict | None:
    scored = [r for r in rows if r["train"]["score"] is not None]
    return max(scored, key=lambda r: r["train"]["score"]) if scored else None


def optimize(candles: list[Candle], funding: list, sid: str, base: dict, grid: dict[str, list], cfg: Config, tf: int, *, train_frac: float = 0.7, min_trades: int = 20,
             dd_penalty: float = 1.5, folds: int = 4, top_k: int = 5, progress: Callable[[float], None] | None = None, cancel: Callable[[], bool] | None = None) -> dict:
    if not 0.3 <= train_frac <= 0.9:
        raise ValueError("train_frac must be within [0.3, 0.9]")
    cs = combos(base, grid)
    for p in cs:
        make(sid, p)  # validate every combination before spending CPU
    n, cut = len(candles), int(len(candles) * train_frac)
    train, test = candles[:cut], candles[cut:]
    total, done = len(cs) * (1 + folds) + top_k + folds, 0

    def tick():
        nonlocal done
        done += 1
        if cancel and cancel():
            raise Cancelled()
        if progress:
            progress(done / total)

    def ev(c, p):
        r = evaluate(c, funding, sid, p, cfg, tf, min_trades, dd_penalty)
        tick()
        return r

    rows = [{"params": p, "train": ev(train, p)} for p in cs]
    ranked = sorted([r for r in rows if r["train"]["score"] is not None], key=lambda r: -r["train"]["score"])
    for r in ranked[:top_k]:
        r["test"] = ev(test, r["params"])  # out-of-sample: parameters were fixed on `train`, never re-fit
    naive = max(rows, key=lambda r: r["train"]["net_profit_pct"])
    if "test" not in naive:
        naive["test"] = ev(test, naive["params"])
    best = ranked[0] if ranked else None
    seg = n // (folds + 1)
    wf = []
    for f in range(folds):
        a, b, c = f * seg, (f + 1) * seg, (f + 2) * seg if f < folds - 1 else n
        tr = [{"params": p, "train": ev(candles[a:b], p)} for p in cs]
        pick = _best(tr)
        wf.append({"fold": f + 1, "train": [candles[a].t, candles[b - 1].t], "test": [candles[b].t, candles[c - 1].t], "params": pick["params"] if pick else None,
                   "in_sample": pick["train"] if pick else None, "out_of_sample": ev(candles[b:c], pick["params"]) if pick else None})
    oos = [w["out_of_sample"] for w in wf if w["out_of_sample"]]
    wf_sum = {"folds": len(wf), "oos_trades": sum(o["trades"] for o in oos), "oos_net_profit_pct_sum": sum(o["net_profit_pct"] for o in oos),
              "oos_profitable_folds": sum(1 for o in oos if o["net_profit_pct"] > 0), "oos_worst_drawdown_pct": max((o["max_drawdown_pct"] for o in oos), default=None),
              "folds_without_valid_pick": len(wf) - len(oos)}
    warnings = [f"{len(cs)} parameter sets tested: the best in-sample result is biased upward by selection (multiple testing). Trust only the out-of-sample numbers.",
                "Optimised parameters are a research output. They are NOT applied or deployed automatically."]
    if not best:
        warnings.append(f"no parameter set produced at least {min_trades} trades on the training window")
    else:
        t = best.get("test")
        if t and t["trades"] < min_trades:
            warnings.append(f"out-of-sample window has only {t['trades']} trades (< {min_trades}): too few to validate")
        if t and t["net_profit_pct"] <= 0 < best["train"]["net_profit_pct"]:
            warnings.append("OVERFITTING LIKELY: profitable in-sample, not profitable out-of-sample")
        elif t and t["score"] is not None and best["train"]["score"] > 0 and t["score"] < 0.5 * best["train"]["score"]:
            warnings.append("OVERFITTING POSSIBLE: out-of-sample score is less than half of the in-sample score")
        edge = [k for k in grid if len(grid[k]) > 2 and best["params"][k] in (min(grid[k]), max(grid[k]))]
        if edge:
            warnings.append(f"best value sits on the grid edge for {edge}: the optimum may lie outside the tested range")
    if oos and wf_sum["oos_profitable_folds"] / len(oos) < 0.6:
        warnings.append(f"walk-forward: only {wf_sum['oos_profitable_folds']}/{len(oos)} out-of-sample folds were profitable")
    if wf_sum["folds_without_valid_pick"]:
        warnings.append(f"{wf_sum['folds_without_valid_pick']} walk-forward fold(s) had no parameter set meeting the minimum trade count")
    if len(oos) > 1:
        sd = statistics.pstdev([o["net_profit_pct"] for o in oos])
        wf_sum["oos_return_stdev_pct"] = sd
    return {"strategy": sid, "combinations": len(cs), "split": {"train_frac": train_frac, "train": [train[0].t, train[-1].t], "test": [test[0].t, test[-1].t]} if train and test else None,
            "settings": {"min_trades": min_trades, "dd_penalty": dd_penalty, "score": "net_profit_pct - dd_penalty * max_drawdown_pct, only if trades >= min_trades; costs included"},
            "best_by_score": best, "best_by_net_profit_only": naive, "top": ranked[:top_k], "all": rows, "walk_forward": {"folds": wf, "summary": wf_sum}, "warnings": warnings,
            "warmup_note": "each window is simulated from scratch, so indicator warm-up consumes its first candles"}
