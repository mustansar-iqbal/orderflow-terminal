# Orderflow AI — Architecture & Roadmap (BTCUSDT, Binance USDⓈ-M Futures)

Status: Phases 0–3 are implemented (Phase 3 offline-tested only: no live model or live analysis run has happened). **Phases 4–7 below are planning only; none is implemented.**
Phase numbers after 2 are a **proposal**; each phase needs explicit user approval before work starts. Requirement IDs (HV-1 …) are stable:
later phases must cite them, and `tests/test_roadmap.py` fails if one disappears from this file.

## 0. Reference and what is (not) adopted

Conceptual reference: <https://github.com/Jakeschincariol/day-trader-skill> (MIT). Only its *workflow ideas* are used. No code is copied.

| Reference idea | Adopted here as |
| --- | --- |
| plan (entry/stop/target) is fixed **before** entry | Phase 4 `TradePlan`, frozen + hashed before any approval |
| "Time Machine": N seeded simulations **plus** replay of every past firing of the same rule, reported separately | Phase 5 validation (HV-*) |
| Budget → Risk → Broker chain; PASS/BLOCK with a reason; human says yes; paper by default | Phase 4 sizing + Risk Manager; Phase 6 paper only; human approval gate |
| "A stop is a plan, not a guarantee"; simulation is "not a prediction" | stated in every report's limitations |
| file/object hand-off between steps | the single immutable `MarketSnapshot` + immutable plan/decision objects |

**Not adopted** (US-stock specific or out of scope): Yahoo Finance / Nasdaq Trader / SEC EDGAR / House Clerk data, news and Congress trackers, Alpaca / Interactive Brokers / any broker or MCP order executor,
opening-range breakouts at the 9:30 ET open, "flat by 3:55 PM" (BTCUSDT trades 24/7: use plan **expiry** instead), PDT rule, share-lot sizing, 60 days of 5-minute bars as the only history.

## 1. Invariants that apply to every future phase

1. PAPER only (`execution_mode: Literal["PAPER"]`). No broker integration, no exchange order / account / signed endpoints, no API keys. A future "live" mode needs its own separate, explicit approval and design.
2. One symbol (BTCUSDT) and the seven timeframes until explicitly extended.
3. All market data enters through the Phase 2 `MarketSnapshot`. Agents and the Risk Manager never fetch their own data.
4. Point-in-time: only confirmed closed candles (`CandleSeries.candles`); `provisional` is price context, never a trigger or a backtest input.
5. Missing/stale/incomplete means `null` + reason and fails closed (BLOCK). Never zero, never a silent substitute.
6. Risk, sizing and validation are **deterministic pure code**. An LLM may *propose* a plan; it can never raise a limit, override a block, or supply a number the Risk Manager trusts.
7. Every result carries sample size, period, assumptions and limitations. An unvalidated result is labelled `UNVALIDATED` and is never presented as evidence of profitability.
8. Timezone-aware UTC everywhere; frozen models with tuples; existing safety scanner is only ever extended.

## 1b. Phase 3 — multi-agent analysts (implemented, offline-tested, NOT live-verified)

`POST /analysis` (manual, Bedrock must be enabled) collects ONE snapshot and runs exactly seven model calls: 4 analysts in parallel (trend, structure, orderflow, momentum) →
bull + bear researchers in parallel (byte-identical input, neither sees the other) → debate synthesis (code, no model call) → trader. `GET /analysis/{id}` reads a stored result (bounded in memory).
No retries or loops at agent level; any failed or rule-breaking agent stops the pipeline and the result is `WAIT` with no trader proposal. A snapshot with missing/stale essential data returns `WAIT` before any model call.

* **Outputs are opinions, not trade approvals.** A `LONG`/`SHORT` proposal has no size, leverage, probability or approval and cannot reach any order path. Phase 4 must still plan, size and risk-check it.
* **Traceability:** every evidence item cites a snapshot `source` id; ids not permitted for that role/field, future or non-closed candles, and stated RSI/ATR/ADX/MACD/CVD values are rejected in code.
* **Footprint:** only `verified` candles expose per-level data; `incomplete` is labelled partial; `unverified` is withheld and can never support a direction. With the live terminal's session-wide trade-id gaps the orderflow agent is expected to answer `insufficient_data`.
* **Current limitations:** no indicators exist in the snapshot (none are invented); footprint detail is sent for 1m/5m/15m only; funding is latest-only; no historical L2 or liquidations; output limited by `AI_BEDROCK_MAX_TOKENS` (default 1024: truncated replies are rejected, raise the setting if agents truncate); the provider's own bounded retry on throttling/timeouts can raise the worst case to 7 × (1 + `AI_BEDROCK_MAX_RETRIES`) calls; prompt quality is untested against the real model.
* **Remaining gates:** one explicitly approved live analysis run to check real model output quality and cost; then approval for Phase 4. Phases 4–7 remain exactly as specified below.

## 2. Known data gaps that constrain the phases below

| Need | Available through the published terminal HTTP API today? | Consequence |
| --- | --- | --- |
| Historical OHLCV + taker-buy volume (all 7 timeframes) | Yes: `/api/klines` (paged by `end`) | Candle-rule replay and Monte Carlo are feasible |
| Historical footprint / delta per level | **No**: live window only | Footprint-based rules cannot be historically validated beyond the live window; such rules stay `UNVALIDATED` |
| Historical order book (L2) | **No** | No rule may depend on historical L2 |
| Historical funding rate | **No**: latest only | Historical funding cost = unknown, not 0; replay reports funding as `unavailable` or uses an explicitly-labelled assumption |
| Historical liquidations | **No**: observed-only, memory-only | Not usable in validation |
| Exchange filters (tick, lot step, min notional), fee tier, margin tiers / maintenance margin | **Not verified**: `/api/symbols` metadata not inspected for these | Sizing must treat missing filters as unavailable → BLOCK; never hardcode unverified values |
| Account equity / open positions | Not available (paper account is ours to define) | Phase 4/6 define a paper account; equity missing → BLOCK |
| Raw aggTrade history | Terminal appears to keep a local parquet history, **not exposed over HTTP** | Using it needs explicit approval and a new, read-only, published contract |

## 3. Requirements and intended phases

Proposed phase order (provisional): **3** AI analyst agents (already deferred, separate approval) → **4** plan + sizing + Risk Manager → **5** historical validation → **6** paper monitor → **7** performance evaluation.
Phase 4 should not be approvable by Phase 3 output until Phase 5 exists; until then every plan is `UNVALIDATED` and cannot reach APPROVE.

### 3.1 Historical Trade Validation — Phase 5
- **HV-1** Replay the *exact* entry, stop, target, invalidation and expiry rules (same code path as live planning) over historical closed candles.
- **HV-2** Monte Carlo scenario simulation: seeded **block bootstrap** of BTCUSDT's own closed candle returns/ranges (blocks preserve volatility clustering), forward from each historical trigger; not a price prediction.
- **HV-3** Deterministic: explicit integer seed stored in the result; same seed + same data + same code version = byte-identical result (tested).
- **HV-4** Historical replay results and simulated results are separate objects/sections; never averaged, merged or presented as one number.
- **HV-5** No look-ahead: decisions at candle *i* use only candles closed at *i*; parameters not tuned on the evaluated window; fixed rule set declared up front. No survivorship/selection bias: evaluate **every** firing in the window (no cherry-picked days), report skipped/invalid periods and data gaps (`missing_intervals`), and record every rule variant tried.
- **HV-6** Every result states: sample size (trades, independent episodes, sim count), date range, timeframe, fees/slippage/funding assumptions, intrabar-ordering assumption, and limitations (single instrument, regime dependence, no market impact, funding unknown). Below a minimum sample size the result is labelled `INSUFFICIENT_SAMPLE`.

### 3.2 Independent Risk Manager — Phase 4
- **RM-1** `evaluate(plan, sizing, account, snapshot, limits) -> RiskDecision` returns **PASS / BLOCK / WAIT** with ordered machine-readable reason codes. Pure function; same inputs → same output; unknown/missing input → BLOCK (fail closed).
  WAIT = plan is valid but its trigger is not yet confirmed (e.g. candle still forming) or a transient condition; BLOCK = rule violated or data unusable.
- **RM-2** Limits: max risk per trade and max daily loss (realised + open risk), from explicit config; no default that risks the whole account.
- **RM-3** Limits: max concurrent exposure (notional and open risk) and max trades per day.
- **RM-4** Minimum reward-to-risk computed on *net* distances (after fees and slippage).
- **RM-5** Stop-loss and invalidation validation: present, correct side for LONG/SHORT, beyond a minimum distance (not inside spread/noise), consistent with the plan, not already breached.
- **RM-6** Stale or incomplete data blocks approval: `CandleSeries.complete/stale`, `Datum.available/stale`, `OrderBook`, `FeedStatus.feed_ok`, unresolved `errors`.
- **RM-7** Independent of the LLM: the function signature has no confidence/score/rationale input; a test asserts no analyst-supplied field can change the decision; the module imports no provider.

### 3.3 Futures position sizing — Phase 4
- **PS-1** `quantity = allowed_risk_usd / risk_per_unit`, where allowed risk comes from account equity × configured risk fraction (equity supplied by the paper account; missing → BLOCK).
- **PS-2** `risk_per_unit = |entry − stop| + round-trip fee per unit + estimated slippage per unit (entry and stop-exit, stop slippage > entry slippage)`. Fee rates and slippage model are explicit config/assumptions, never silently defaulted.
- **PS-3** Round down to exchange lot step; enforce min notional, leverage cap and max notional exposure. Leverage is an *upper bound*, not a target.
- **PS-4** Account for expected funding over the planned hold (funding intervals crossed × latest rate × notional; latest rate flagged as an estimate) and **liquidation distance**: require the stop to be reached well before the estimated liquidation price (margin mode, maintenance margin and buffer explicit). Unknown margin tiers → BLOCK.
- **PS-5** The default size is never the full balance; a computed size above any cap is clipped to the cap, or the plan is BLOCKED if the clipped size breaks the risk-per-trade rule.

### 3.4 Entry and exit planning — Phase 4
- **EP-1** Entries trigger only on a **confirmed closed** candle of the plan's timeframe from `CandleSeries.candles` (never `provisional`, never intrabar).
- **EP-2** A frozen `TradePlan` (direction, entry, stop, target(s), invalidation, expiry, timeframe, snapshot_id, hash) must be complete **before** Risk evaluation; an approved plan cannot be edited (a change = a new plan + new decision).
- **EP-3** No chasing: the plan dies (EXPIRED/INVALIDATED, not re-armed) if invalidation is hit, expiry passes, or price has moved beyond a configured max-chase distance from the planned entry before fill.
- **EP-4** LONG and SHORT are symmetric and both tested, including stop-side validation and R:R.

### 3.5 Paper trade monitoring — Phase 6
- **PM-1** Simulated fills with a conservative model: slippage, fees, partial fills (bounded by observed top-of-book depth; unknown depth → no optimistic full fill) and funding charged at settlement times (a missed settlement is `unknown`, not 0).
- **PM-2** Monitor stop, target, invalidation and expiry on confirmed closed candles; if stop and target are both inside one candle, **assume the stop first** (pessimistic). A stop is a plan, not a guarantee: gap/slippage beyond the stop is recorded.
- **PM-3** Append-only decision/outcome log (snapshot_id, plan hash, risk decision + reason codes, fills, exits, costs, versions). No secrets. This is the sole input to Phase 7.

### 3.6 Performance evaluation — Phase 7
- **PE-1** Metrics: trade count, win rate, expectancy, average R, profit factor, max drawdown (in R and equity), each with sample size and a bootstrap confidence interval; drawdown/profit factor undefined on empty or all-winning samples = `null` + reason.
- **PE-2** Strict **chronological** in-sample / validation / out-of-sample splits (no shuffling); parameters chosen on in-sample, confirmed on validation, out-of-sample is used once and every look is recorded. Walk-forward preferred over a single split.
- **PE-3** All performance is **net** of fees, slippage and funding; gross figures may be shown only beside net.
- **PE-4** Never present an unvalidated backtest as evidence of profitability: output carries `UNVALIDATED` unless the validation criteria (declared in advance, with minimum sample size) are met on out-of-sample data, and even then states it is not a prediction.

## 4. Decisions needed before Phase 4 (do not guess)
Paper account size/equity source; risk-per-trade and daily-loss numbers; max leverage and max notional; fee tier and maker/taker assumption; margin mode (isolated vs cross); slippage model; where exchange filters/margin tiers come from (a published terminal contract, or explicit config); minimum sample size and OOS criteria for "validated".

## 5. Traceability (update the status column as phases land)

| IDs | Phase | Status |
| --- | --- | --- |
| Analyst agents A–G, `/analysis` | 3 | implemented, offline-tested; live run not yet approved |
| HV-1 … HV-6 | 5 | not started |
| RM-1 … RM-7 | 4 | not started |
| PS-1 … PS-5 | 4 | not started |
| EP-1 … EP-4 | 4 | not started |
| PM-1 … PM-3 | 6 | not started |
| PE-1 … PE-4 | 7 | not started |
