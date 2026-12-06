# Orderflow Terminal

Live **Binance USDⓈ-M Futures** order-flow terminal: footprint, volume profile, delta/CVD, order book, liquidations, liquidity & S/R confluence,
indicators, drawing tools, a backtester + Python Strategy Lab, and an optional (paper-only) multi-agent AI analysis service.

**Stack:** FastAPI + asyncio backend · React 18 / TypeScript / Vite / Zustand / Tailwind frontend · lightweight-charts + custom canvas layers · optional TimescaleDB / DuckDB / Parquet.

**No mock data in the terminal.** Every price, footprint cell, delta, CVD point and book level comes from Binance streams or REST.
Public market data only: **no API keys, no order execution** (live trading does not exist and is not switchable by config).

![Dashboard](docs/screenshots/01-dashboard.png)

| Chart | Footprint | Split |
|---|---|---|
| ![Chart](docs/terminal-chart.png) | ![Footprint](docs/terminal-footprint.png) | ![Split](docs/terminal-split.png) |

---

## Features

### 1. Live market data pipeline
* Two shared Binance upstream sockets (`/public/stream` for depth, `/market/stream` for aggTrade / kline / markPrice / forceOrder / miniTicker), refcounted SUBSCRIBE/UNSUBSCRIBE per symbol, reconnect with backoff + jitter.
* Per-symbol engine: dedupe by `aggId`, gap counting, order-book sync (Binance snapshot + `U ≤ lastUpdateId ≤ u`, `pu == prev u`, else resync).
* 100 ms batching to the browser over `/ws`; per-client queues, slow-client drop → `resync`.
* Honest **LIVE** state: socket open + snapshot loaded + both upstreams connected + a market event for the selected symbol < 5 s old.
* Symbols: any Binance USDⓈ-M symbol (symbol picker with tickers); up to 3 symbols per client. Timeframes: `1m 2m 3m 5m 15m 30m 1h 4h 1d` (2m derived from 1m).

### 2. Footprint (order-flow clusters)
* Built from **executed aggTrades only** (bid = aggressive sell, ask = aggressive buy; delta = ask − bid). REST backfill (~20k trades) joined contiguously to the live stream; coverage start is shown, uncovered candles stay blank (never synthesised).
* 8 cell modes: **Bid × Ask**, **Volume**, **Delta**, **Delta + Volume**, **Imbalance**, **Diagonal imbalance**, **Stacked imbalance**, **Volume profile per candle**.
* Configurable imbalance ratio / min volume / stack length, tick grouping, colour normalisation (per candle / on screen), POC highlight, delta/volume footer, OHLC strip, compact numbers, delta % mode.
* Footprint is a layer on the main chart (shared time/price axes, drawings and indicators kept). Views: **Chart / Footprint / Split**.

### 3. Volume profile & auction tools
* Profiles: **Visible range, Session, Composite, Fixed range, Developing POC/VA**, plus per-candle profiles.
* **POC, VAH/VAL** (CME rule), **HVN / LVN**; side panel with profile statistics.
* Reference levels: previous day / week H-L, session H-L, **Initial Balance**, **Opening Range**, **Anchored VWAP**.
* One-click *Profile ▾* menu and Footprint / Auction presets.

### 4. Delta, CVD, order-flow signals
* Delta / CVD panels from kline taker-buy volume (full 500-candle history) + footprint delta from real trades.
* **Order Flow tab / table** with confirmed (non-repainting) signals: bullish/bearish **CVD divergence**, **buy/sell absorption** (aggression without progress), **buy/sell-delta exhaustion** at new highs/lows.
* Toast / sound **alerts** for new confirmed signals and large observed liquidations (no burst of old alerts on load).

### 5. Order book, tape, large trades
* MBP order book (200 levels/side) with depth, sorting and filtering; dedicated Order Book page.
* **Speed of Tape**, **Large Trades** feed (threshold `LARGE_TRADE_USD`, default $250k) and chart overlay.
* Mark price / funding / index, last-vs-mark-vs-mid price source selector.

### 6. Liquidations
* Binance `!forceOrder@arr` via the shared upstream: validated, normalised (SELL = long liquidated, BUY = short liquidated), deduped, bounded history (5000).
* Tabs: **Feed** (search / side / min notional / sort / pause), **Heatmap** (price × time), **Clusters** (click = highlight on chart), **Diagnostics**.
* Chart overlays: Liq, Large, Zones, Clusters.
* *Limit:* Binance sends at most one liquidation snapshot/symbol/second; data = observed events since backend start (in memory), not exchange-wide totals.

### 7. Liquidity & Support/Resistance confluence
* Backend engine scores **potential** S/R & liquidity zones from five evidence classes: order-book walls (30%), large trades (25%), liquidations (20%), historical swing/rejection/consolidation levels (15%), volume profile (10%).
* Historical S/R is deterministic and non-repainting (closed candles only). Zones are labelled *Potential Support / Resistance / Liquidity Cluster / Mixed*, never "confirmed".
* Chart overlay + dedicated **Liquidity & S/R Levels** panel.

### 8. Market Context
Transparent rule-based summary (Bullish / Bearish / Neutral / Conflicting / Insufficient data): structure, trend, CVD, book imbalance, zones, large trades, liquidations, signals. Every factor shows its inputs. It describes conditions; it is **not** a recommendation.

### 9. Indicators (28)
Rendered on the price pane or in separate panes; all pure, causal and zero-throw; each has backtest metadata (warm-up, causality).

| Group | Indicators |
|---|---|
| Trend | SMA, EMA, WMA, VWAP (session, UTC), Supertrend, Ichimoku, Parabolic SAR, ADX/DMI |
| Momentum | RSI, MACD, Stochastic, Stochastic RSI, CCI, Williams %R, ROC |
| Volatility | Bollinger Bands, ATR, Keltner, Donchian, Standard Deviation |
| Volume | Volume, Volume MA, OBV, MFI, Anchored VWAP |
| Order flow | Delta, Volume Delta %, CVD |

### 10. Drawing tools (47 tools)
Stored in market coordinates (time, price), so they stay pinned under zoom/pan/timeframe change. Magnet mode, per-timeframe or all-timeframe scope, lock/hide, styles.
* **Lines:** trend, horizontal line/ray, vertical, extended line/ray, ray, info line, cross line, arrow
* **Fibonacci:** retracement, extension, trend-based extension, channel, time zones, fan, arcs, spiral
* **Geometric:** rectangle, ellipse, triangle, parallel channel, regression trend, pitchfork (+ Schiff / modified Schiff), disjoint channel
* **Annotation:** text, callout, price label/note, arrow & flag markers, brush, highlighter
* **Measure:** price range, date range, price & % change, bar count, risk/reward, **long/short position planner** (account, risk %, leverage, fees)

### 11. Backtesting (`/api/bt`)
* Candle-by-candle simulator with strict **no look-ahead** (decision on close of candle *i* fills no earlier than candle *i+1*), gap handling, ambiguous stop/target candles resolved with lower-timeframe data or conservatively (stop first), fees / slippage / funding, tick/step rounding.
* Built-in strategies: EMA Crossover, EMA Retest, RSI Mean Reversion, Supertrend flip, ICT Silver Bullet, Custom rule builder.
* Metrics from one source of truth (net P&L = gross − slippage − fees − funding), equity curve, **Monte-Carlo risk-of-ruin**, run comparison, saved runs, background jobs with progress/cancel.
* **Optimizer:** capped parameter grid, drawdown-penalised score, min trade count, train/test split, rolling **walk-forward**. Reports only; never auto-applies parameters.

### 12. Strategy Lab (`/api/lab`)
Monaco-based Python editor for custom strategies: script library (EMA crossover, EMA retest, RSI reversal, MACD, Bollinger, outside-bar continuation, ICT Silver Bullet, custom template), versions, duplicate, static validation + format, local data inventory, sandboxed script runs that reuse the backtest job/run tables.

### 13. Historical data infrastructure (`backend/app/history`, CLI)
Standalone, offline-tested pipeline: Binance archive (`data.binance.vision`) → checksummed **zstd Parquet** → **DuckDB** validator and coverage catalog. Per-day validation reports, sticky QUARANTINED state, no-overwrite ingest, raw source preservation, resumable batch driver with stop conditions (disk, storage growth, error streaks). See [`docs/HISTORICAL_BACKTEST_PLAN.md`](docs/HISTORICAL_BACKTEST_PLAN.md).

### 14. AI Intelligence (optional, separate service in `ai/`)
* Read-only service (`:8100`) that takes **one immutable market snapshot** from the terminal and runs **7 model calls**: 4 analysts (trend, structure, order flow, momentum) in parallel → bull + bear researchers → code-side debate synthesis → trader proposal.
* Strict schemas, source-id traceability, metric-claim and unsupported-number guards, direction/conflict gates. Missing/stale/unverified data fails closed to `WAIT`.
* **PAPER only**, BTCUSDT only, no order path, no keys in code, Bedrock **off by default** (explicit config + manual trigger + confirm dialog; rate-limited).
* UI pages: AI Intelligence, Agent Workflow, Analysis History.
* Offline deterministic demo with synthetic data + mock provider: [`ai/demo/README.md`](ai/demo/README.md). Roadmap & requirements: [`ai/ARCHITECTURE_ROADMAP.md`](ai/ARCHITECTURE_ROADMAP.md).

### 15. Workspace, settings, diagnostics
* App pages: Dashboard, Order Flow, Order Book, Liquidations, AI Intelligence, Agent Workflow, Analysis History, Backtesting, Strategy Lab, Settings.
* Settings centre (17 categories; data / calculation / visualisation / alerts are separate switches) with persistence, backup/restore, resizable panels, persistent viewport, *Go to Live*, error boundaries per panel.
* **Diagnostics** tab and status bar: backend, WebSocket, upstream, REST, latency, gaps, stale-feed detection, `/api/price-check`.
* Optional **TimescaleDB** persistence (batched aggTrade writer) and Docker Compose deployment.

---

## Screenshots

| Market | Order flow | Order book |
|---|---|---|
| ![](docs/screenshots/02-market.png) | ![](docs/screenshots/03-orderflow.png) | ![](docs/screenshots/04-orderbook.png) |
| **AI Intelligence** | **Liquidations** | **Backtesting** |
| ![](docs/screenshots/05-ai-intelligence.png) | ![](docs/screenshots/05-liquidations.png) | ![](docs/screenshots/07-backtesting.png) |

---

## Quick start (no Docker)

Requires Python 3.12 and Node 20+.

```bash
# terminal 1 - backend (http://localhost:8000)
cd backend && python3.12 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/uvicorn app.main:app --port 8000

# terminal 2 - frontend (http://localhost:5173)
cd frontend && npm install && npm run dev
```

Optional AI service (needs `ai/requirements-ai.txt`; Bedrock stays disabled unless you opt in via `AI_*` env vars):

```bash
cd ai && python3.12 -m venv .venv && .venv/bin/pip install -r requirements-ai.txt
AI_TERMINAL_URL=http://localhost:8000 .venv/bin/uvicorn orderflow_ai.main:app --port 8100
```

Historical ingestion (optional, `backend/requirements-history.txt`):

```bash
cd backend && .venv/bin/python -m app.history.cli ingest --symbol BTCUSDT --start 2026-10-01 --end 2026-10-31
```

## Docker

```bash
cp .env.example .env        # set POSTGRES_PASSWORD
docker compose up --build   # http://localhost:8080
```

Cloud: same images behind an HTTPS/WSS reverse proxy (Caddy/ALB); `/ws` needs Upgrade headers (see `frontend/nginx.conf`).
Set `CORS_ORIGINS`, a strong DB password, `LOG_LEVEL=INFO`. The backend health check fails when the feed is stale (`/api/health.feed_ok`), not merely when HTTP answers.

### Configuration (`.env`, see `backend/app/config.py`)

| Variable | Default | Purpose |
|---|---|---|
| `DEFAULT_SYMBOLS` | `BTCUSDT,ETHUSDT,SOLUSDT` | Symbols kept warm |
| `FOOTPRINT_BACKFILL_TRADES` | `20000` | aggTrades loaded via REST to seed footprint |
| `LARGE_TRADE_USD` | `250000` | Large-trade threshold |
| `STALE_AFTER_SECONDS` | `5` | Feed-staleness limit for LIVE |
| `CORS_ORIGINS` | localhost 5173/8080 | Allowed origins |
| `DATABASE_URL` | empty | Empty = persistence disabled |
| `LOG_LEVEL` | `INFO` | Logging |

---

## Architecture

```
Binance WS ─ UpstreamStream (shared, backoff+jitter) ─ Hub / SymbolEngine ─ 100 ms batch ─ /ws ─ Zustand store ─ canvas / charts
                                (dedupe aggId, gap count, book sync)
Binance REST ─ klines / aggTrades backfill / exchange info ─┘
                                                            ├─ /api/bt, /api/lab ─ backtester + Strategy Lab (SQLite store)
Terminal HTTP API ─(read-only GET)─ ai/ service (:8100) ────┘  snapshot → 7 agents → WAIT / LONG / SHORT proposal (paper only)
```

* Delta convention: `m=true` (buyer is maker) → aggressive SELL → bid volume; `m=false` → aggressive BUY → ask volume.
* Footprint live trades arriving during backfill/reconnect are buffered, then replayed in id order.

### REST API
`GET /api/health` (feed truth) · `/api/symbols` · `/api/tickers` · `/api/klines` · `/api/footprint?symbol=&interval=&group=` · `/api/liquidations` · `/api/diagnostics` · `/api/price-check`
· Backtest `/api/bt/{strategies,coverage,candles,jobs,runs}` · Lab `/api/lab/{scripts,validate,format,inventory,data,run}` · AI service `/health`, `POST /snapshots`, `POST /analysis`, `GET /analysis/{id}`.

### `/ws` protocol (JSON)
Client→server: `{"op":"subscribe","symbol":"BTCUSDT","interval":"1m","group":1}` · `{"op":"ping"}` (20 ops / 10 s).
Server→client: `hello`, `snapshot`, `batch` (`trades:[aggId,ts,price,qty,buyerIsMaker,tickLevel]`, `large`, `book`, `sent_ms`), `kline`, `status` (1 Hz), `liq`, `liq_init`, `resync`, `error`, `pong`.

### Repository layout
```
backend/   FastAPI app: binance/ (WS+REST), core/ (engine, footprint, orderbook, liquidations, confluence, sr_history), backtest/, lab/, history/, persist.py, migrations/
frontend/  React app: components/ (chart layers, panels, ai/, backtest/, lab/), pages/, lib/ (footprint, profile, levels, orderflow, sr, indicators/, drawings/, settings/, backtest/)
ai/        Optional AI analysis service, tests and offline demo
docs/      Screenshots + historical-data / backtest plan
```

---

## Tests

```bash
cd backend && .venv/bin/pytest -m "not live"    # unit: footprint, orderbook, backoff, liquidations, confluence, history, ...
cd backend && .venv/bin/pytest -m live -s       # REAL Binance: raw-vs-calculated, symbol switch, forced reconnect, 2 clients
cd frontend && npx vitest run                   # indicators (+ causality audit), footprint, profile, drawings, settings, ...
cd ai && ../ai/.venv/bin/pytest                 # AI service (offline, fake terminal, no model calls)
```

## Known limitations (honest status)

* **Footprint history** is limited to the last ~20k aggTrades per symbol from REST; earlier candles are blank, never synthesised. Deeper history needs the archive pipeline (`history/`).
* **Liquidations** are observed events only (≤1 per symbol per second from Binance), kept in memory.
* **Not available historically:** L2 order-book history and liquidation history have no public archive; strategies depending on them cannot be backtested before recording begins.
* CVD in the lower panel is continuous over loaded klines, not session-reset.
* Latency exchange→backend uses local vs exchange clocks; clock skew affects it.
* Docker Compose and the Postgres persistence path were written but **not run** in the build environment.
* AI analysis: output quality against a real model is unverified (offline-tested only); outputs are opinions, never trade approvals.
* **Not implemented:** live/paper execution, scanner UI, options module, authentication (architecture hooks only: rate-limited WS, CORS allow-list).

> This is a research/analysis tool, not financial advice. Backtests and AI outputs are `UNVALIDATED` hypotheses, not evidence of profitability.
