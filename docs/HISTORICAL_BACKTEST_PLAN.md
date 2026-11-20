# Implementation Plan — Historical Data Infrastructure & Strategy/Backtesting

Status: **PLAN ONLY. No existing module was modified.** Every "Implemented/Partial" claim below was checked against source
(or, for Binance archive coverage, against the live `data.binance.vision` listing on 2026-11-20).
Legend: ✅ Implemented · 🟡 Partially implemented · 🔵 Proposed (does not exist).

---

## 1. Baseline audit (what actually exists)

| Area | Status | Evidence / honest limit |
|---|---|---|
| Live Binance ingestion (`UpstreamStream` → `Hub` → `SymbolEngine`) | ✅ | `core/hub.py`, `core/engine.py`. Live only. |
| Footprint (per-level bid/ask, delta, POC) | ✅ live / 🟡 history | `FootprintStore` is **in-memory**, `max_candles=3000` 1m candles (~2 days), 1m base merged to higher TFs. Rejects `agg_id <= last` (no out-of-order merge). Backfill ≈ 20k aggTrades via REST. |
| Klines history | 🟡 | `rest.klines()` pages back arbitrarily via `end_ms` (1500/request) and exposes taker-buy volume (used for delta). **Fetched on demand, never stored**; costs REST weight on the live IP. |
| Trade persistence (`persist.py`, `agg_trades`) | 🟡 | Optional (`DATABASE_URL`). Written **only from live `_apply`**, not from `_apply_backfill` → permanent holes at every restart/reconnect. Float columns, no sealing/manifest, never validated against a real Postgres/Timescale in this repo. Not usable as a backtest source as-is. |
| `liquidations` SQL table | 🟡 (schema only) | Table exists in `001_init.sql`; **no writer anywhere**. Live `LiqStore` is a 5000-event in-memory deque of *observed* `!forceOrder` events. |
| Order book | ✅ live / ❌ history | `orderbook.py` keeps current ladder only. Zero L2 history. |
| Confluence / S-R (`confluence.py`, `sr_history.py`) | ✅ live / 🟡 history | `sr_history` is deterministic from klines (replayable). `confluence` depends on sampled L2 walls, 1 Hz trail, large-trade windows — all in-memory, so **not reproducible historically**. |
| Mark / funding / OI | 🟡 | Latest mark+funding cached in `eng.mark`; **no funding-rate or OI endpoint in `rest.py`**, nothing stored. |
| Indicators (28) | ✅ | `frontend/src/lib/indicators/*`: pure, batch-array, zero-throw. Only `import type` from `store` → **runnable headless in Node** (vitest already does). `indicators/store.ts` / `layout.ts` (Zustand+localStorage) are the only impure parts. |
| Order-flow signals (`lib/orderflow.ts`) | ✅ live / ⚠ look-ahead | See §4.3 — two confirmed hindsight leaks. |
| Drawings, presets, layout, backups | ✅ | Untouched by this plan. `longpos/shortpos/rr` are planning drawings, not simulators. |
| Backtester, strategy API, replay, fill simulation, reports | 🔵 | None exist. |
| Tests | ✅ | 49 backend (pytest), 240 frontend (vitest) at last run. |

## 2. Historical data gap analysis

Checked against `data.binance.vision/data/futures/um/` (listing + real file samples).

| Dataset needed | Needed for | Source | Coverage | Stored today | Gap / action |
|---|---|---|---|---|---|
| aggTrades | footprint, delta, tape, fills | archive daily/monthly; REST for last ~day | BTCUSDT from 2019-12-31. **~1.7M rows, 115 MB CSV, 21 MB zip per day** (BTC). ≈630M rows/yr | live-only, with holes | 🔵 ingest + seal. Est. 6–10 GB/yr/symbol in zstd Parquet vs tens of GB in row-store (estimate; measure in P1) |
| klines (1m base, with taker-buy) | all bar strategies, HTF context | archive + REST | full | not stored | 🔵 ingest; derive other TFs from 1m (same rule as `FootprintStore`) |
| markPriceKlines / indexPriceKlines / premiumIndexKlines | liquidation/margin sim, basis | archive | full | no | 🔵 ingest |
| fundingRate | funding PnL | archive (monthly) + REST `/fapi/v1/fundingRate` | full | no | 🔵 ingest (REST client addition) |
| metrics (OI, top-trader L/S, taker L/S) | regime/sentiment features | archive daily, 5-min | **from 2020-09** | no | 🔵 ingest. Timestamp semantics must be verified before use (see §4.2) |
| bookDepth (aggregated ±1..5% depth, ~30 s) | coarse liquidity context | archive daily | **from 2023-01** | no | 🔵 optional; **NOT a substitute for L2 diffs** |
| bookTicker | spread model | archive | present | no | 🔵 optional, large |
| **L2 order-book diffs / snapshots** | wall/confluence strategies, queue-position fills | **Not in public archive** | none | none | ❌ **Unbuyable gap.** Only forward recording from now. Confluence-zone strategies cannot be backtested before recording begins |
| **Liquidation events** | liquidation-cluster strategies | **No archive dataset exists** (not in listing) | none | 5000-event RAM | ❌ Forward recording only |
| Exchange metadata history (tick, min notional, brackets, fee tiers) | realistic sizing/fees | REST gives *current* only | n/a | `hub.meta` current | ❌ Snapshot from now; backtests use user-declared fee model + current tick, flagged as approximation |
| Symbol lifecycle (delistings) | survivorship bias | unverified | — | no | 🔵 verify in P1; until then report "survivorship-unsafe" |

Rule: any backtest touching an ❌ dataset is labelled `data_quality: forward_recorded_only` and refuses date ranges before recording start.

## 3. Architecture (decoupled)

```
LIVE PATH (unchanged)                       HISTORICAL PATH (new, separate processes)
Binance WS ─ UpstreamStream ─ Hub ─ SymbolEngine ─ WS ─ UI
                      │ (P5 only: additive, bounded, non-blocking tap)
                      ▼
              Recorder (L2 top-N, liquidations, meta)  ─┐
                                                        ├─▶ sealed store (Parquet, immutable)
 Archive downloader (data.binance.vision, checksum) ────┤        + catalog (manifests, hashes)
 REST tail-filler (throttled, ≤ small % of weight) ─────┘                │ read-only
                                                                         ▼
                                             HistoryStore API (DuckDB) ─ bar-set materializer
                                                                         │ immutable, content-hashed bar sets
                                                                         ▼
                                  Backtest worker (Node, separate process, queue) ─▶ run results + manifest
                                                                                          │
                                                                          UI results panel / chart overlay
```

### 3.1 Storage (🔵)
- **Parquet (zstd), partitioned `dataset/symbol/YYYY-MM-DD.parquet`, queried by embedded DuckDB.** Why: read-only embedded engine = trivial isolation from live; immutable files = reproducibility; ~10× smaller than row store; no extra service (Docker/Timescale unverified here).
- Existing `agg_trades` Timescale writer stays as-is (preserved, optional). It is **not** the backtest source.
- **Catalog** (single SQLite/DuckDB file): per partition → `{dataset, symbol, date, source_url, source_sha256 (Binance `.CHECKSUM`), rows, min/max id, min/max ts, content_sha256, schema_version, ingested_at, sealed}`. Sealed partitions are never rewritten; corrections create a new `dataset_version`.
- **Validation at ingest (fail closed):** checksum match; aggTrade ids contiguous (reuse the id-gap rule from `FootprintStore.add`, not a new one); ts monotonic; no future ts; price/qty > 0; row count vs min/max id.
- Prices kept as scaled integers (tick/qty precision), not float, in the archive to avoid cross-platform drift.
- **New dependencies (justify, all Python, backend only):** `duckdb` (query), `pyarrow` (Parquet write). Neither is installed in `.venv` (verified); stdlib cannot write Parquet. Both are mainstream, actively maintained.

### 3.2 Retrieval API (🔵) — `backend/app/history/` (new package)
- `ingest/` archive downloader, REST tail-filler, validators · `store/` layout + catalog · `query/` readers.
- Point-in-time contract: every reader takes `as_of_ts` and **cannot return** rows with `ts > as_of_ts` (enforced in the SQL layer, not by caller discipline). Higher-TF bars only returned when closed at `as_of_ts`.
- `materialize_barset(symbol, tf, [start,end), fields, dataset_versions)` → immutable file (`[t,o,h,l,c,v,takerBuy]` = the exact `Kline` tuple the UI/indicators already use, plus funding/OI/mark columns, optional per-level footprint built with the existing `core/footprint.py` aggregation — not re-implemented). Name = content hash.
- CLI: `python -m app.history sync|verify|inspect`. No HTTP exposure in v1.

### 3.3 Isolation from live ingestion
- Separate OS processes for ingest, materialize, backtest. Backtest worker never imports `Hub`/`SymbolEngine`; mounts store read-only; runs at low priority with a job-queue concurrency of 1 by default and per-job memory/time cap.
- Bulk history comes from the CDN archive (does not consume Binance REST weight). REST tail-fill is the only shared-IP risk → hard token-bucket cap (default ≤20% of weight budget), and it yields to the live path on any 429.
- **Only touchpoint on live code (P5):** an additive observer hook in `Hub` feeding a bounded queue; overflow drops + counts, never back-pressures. Alternative (a second WS connection) was rejected: it duplicates Binance ingestion.

### 3.4 Where strategies run — decision
Indicators/order-flow logic exist **only in TypeScript**. A Python backtester would force re-porting 28 indicators + `detectFlow` (violates "don't duplicate"; guarantees chart-vs-backtest drift). **Decision: Node runner reusing `frontend/src/lib/indicators/*`, `orderflow.ts`, `context.ts` directly** via `vite-node` (ships with the existing vitest; no new dependency). Python side only prepares data.

## 4. Backtesting engine (🔵)

### 4.1 Strategy API
`{ id, version, params(schema → existing sanitizeParams), warmup, onBar(ctx) → Order[] }`. `ctx` exposes read-only **closed** bars `[0..i]`, `ctx.ind(id, params)` backed by the existing indicator registry (WYSIWYG: what's on the chart is what's tested), position/equity state. No wall clock, no network, no unseeded randomness. JSON rule-spec authoring is a later phase.

### 4.2 Look-ahead protection (enforced by construction + tests)
1. **Bar-close execution:** decision at close of bar *i* → order eligible no earlier than open of *i+1*. Forming bar is never visible.
2. **Prefix-invariance harness:** for every indicator/signal, `f(full)[i] == f(prefix(0..i))[i]` for all *i*. Anything failing is flagged `causal:false` and is blocked from backtests (or only usable at `i + lag`).
3. **Data-availability timestamps:** funding known only at its time; OI/L-S `metrics` rows used only after `create_time + period` until semantics are verified (conservative 1-period lag).
4. **HTF joins** use only HTF bars whose close ≤ current LTF close.
5. **Hindsight fields banned from decisions:** signal `status` (`confirmed/failed` is computed from *future* candles) — strategies may use `detectedAt`/kind only.
6. **Holdout lock:** final X% of range sealed; access logged; every run counted per strategy (multiple-testing deflation noted in reports).

**Confirmed leaks in existing code (documented, NOT yet touched):**
- `detectFlow` divergence threshold uses `avgVol = mean(all closed volumes)` → uses the future. Also `status` is hindsight (above).
- `ichimoku().chikou` writes `close[i]` into index `i-disp` → future data at plot index (fine for chart, forbidden for decisions).
- Remaining 26 indicators: *unverified* — P0 harness decides. (Recursive ones like PSAR/ADX/Supertrend/RMA are expected causal.)
Fix path (P0/P3, additive): a `causal` flag/param with defaults preserving today's chart output, locked by golden-output regression tests.

### 4.3 Fill & cost model
Market fills at next-bar open ± slippage (fixed bps v1; ATR/volume-scaled v2); maker/taker fees from user-declared tier; funding PnL applied at funding timestamps; leverage/margin/liquidation via mark-price klines; tick/min-notional rounding from current exchange meta (flagged approximation). Limit orders in v1 fill only if bar trades *through* the price (conservative, no queue-position claim). Trade-level limit fills with queue estimation = P6, labelled approximate (no L2 history).

### 4.4 Reproducibility
Run manifest = `{engine_version, strategy_source_sha256 (repo is not a git repo → content hash), params, barset content hashes, fee/slippage model, seed, range}`; `run_id = hash(manifest)`. `backtest verify <run_id>` re-runs and asserts identical result hash. Deterministic ordering, seeded PRNG only, Node version recorded.

### 4.5 Outputs
Trades, equity curve, drawdown, return, Sharpe/Sortino (annualisation stated), profit factor, win rate, expectancy, exposure, fees+funding paid, MFE/MAE, per-period breakdown; data-quality banner (§2 ❌ rows). Stored beside the manifest; UI loads via run API.

## 5. Phased delivery (each phase ends green: `pytest` + `vitest` + `tsc`)

| Phase | Scope | Touches existing code? | Exit criteria |
|---|---|---|---|
| **P0 Audit harness** | Test-only: prefix-invariance for 28 indicators + `detectFlow`; golden snapshots of current outputs | No (new tests) | Leak list finalised; goldens committed |
| **P1 Store + ingest** | `app/history/`: archive downloader, validators, Parquet layout, catalog, `verify` CLI; klines/aggTrades/funding/mark first | No (new package; additive `rest.py` funding method only if chosen) | 1 symbol × 30 days sealed; checksum + id-continuity pass; offline fixture tests |
| **P2 Retrieval + bar sets** | `as_of` readers, bar-set materializer, determinism test | No | Same inputs → byte-identical bar set; look-ahead query test fails closed |
| **P3 Backtest core** | Node runner, strategy API, broker/cost/funding, metrics, manifest, `verify` | Additive `causal` metadata in `indicators/index.ts`, causal option in `detectFlow` | Golden tests unchanged; re-run hash identical; known-answer broker tests |
| **P4 Jobs + isolation** | Queue, worker process, caps, results store, read-only API | Additive route(s) in `main.py` | Load test: live WS latency unchanged while a backtest runs |
| **P5 Forward recorders** | L2 top-N, liquidations, meta snapshots via Hub tap | **Hub tap (only live-code change)** | Live batch/gap tests unchanged; overflow drops counted, no back-pressure |
| **P6 Order-flow strategies** | Footprint-level bars, trade-replay fills | No | Footprint bar equals live `FootprintStore` on same trades (parity test) |
| **P7 UI** | Results panel, trade markers overlay, strategy picker | New Zustand slice + panel; settings keys additive | Existing settings/drawings/presets/backup tests pass; migration test proves old saved state loads untouched |
| **P8 Governance** | Walk-forward, holdout lock, Monte-Carlo | No | Run-count/holdout access logged |

## 6. Regression-test matrix (existing modules affected)

| Module | Why touched | Regression guard |
|---|---|---|
| `indicators/index.ts`, `run.ts` | `causal` metadata | Golden outputs for all 28 on fixed fixture; `sanitizeParams` unchanged |
| `lib/orderflow.ts` | causal option | Golden `detectFlow` output (default path byte-identical) |
| `core/hub.py` | P5 tap | Existing live/gap/ws tests + new "tap overflow never blocks flush" test |
| `main.py` | read-only run routes | Existing route tests + CORS/validation unchanged |
| `rest.py` | funding/OI endpoints (additive) | Existing rate-limit/kline-paging tests |
| `store.ts` / settings / drawings / presets / backup | new keys only | Load pre-change saved blobs → identical state; export/import round-trip |
| `persist.py` | **not modified**; kept as optional live-capture | Existing tests |

## 7. Decisions requested (defaults shown; proceed with defaults if unanswered)
1. **Storage:** Parquet + DuckDB (default) vs. extend Timescale.
2. **New deps:** `duckdb`, `pyarrow` (default: approve).
3. **Initial universe/depth:** default BTCUSDT + ETHUSDT, 12 months aggTrades (~15–25 GB disk est.), klines/funding/mark since 2020.
4. **Authoring:** TS strategy modules first (default); JSON rule-builder later.
5. **Forward L2/liquidation recording (P5):** default yes, top-20 levels @1 s, ~N GB/month to be measured; confirm retention.
6. **Is this repo going under git?** Not a git repo now; run manifests fall back to source content hashes.

## 8. Explicitly out of scope / not claimed
Queue-position-accurate limit fills before L2 recording exists; historical liquidation or wall-based strategies pre-recording; survivorship-safe universes (unverified); live trading/execution.
