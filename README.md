# Orderflow Terminal (Phase 1)

Live Binance USDⓈ-M Futures order-flow terminal. FastAPI + asyncio backend, React/TS/Vite/Zustand/Tailwind frontend.
No mock data anywhere: every price, footprint cell, delta, CVD point and book level comes from Binance streams or REST.

Views: Chart / Footprint / Split (toolbar toggle).

![Chart](docs/terminal-chart.png) ![Footprint](docs/terminal-footprint.png) ![Split](docs/terminal-split.png)

## Run locally (no Docker)
```bash
cd backend && python3.12 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/uvicorn app.main:app --port 8000          # terminal 1
cd frontend && npm install && npm run dev            # terminal 2 -> http://localhost:5173
```
## Docker (one command; **not verified in this build, see Known limitations**)
```bash
cp .env.example .env   # set POSTGRES_PASSWORD
docker compose up --build   # http://localhost:8080
```
Cloud: same images behind an HTTPS/WSS reverse proxy (Caddy/ALB); `/ws` needs Upgrade headers (see `frontend/nginx.conf`).
Set `CORS_ORIGINS`, a strong DB password, `LOG_LEVEL=INFO`. Restart policies are `unless-stopped`; the backend container
health check fails when the feed is stale (`/api/health.feed_ok`), not merely when HTTP answers.

## Data pipeline
`Binance WS → UpstreamStream (shared, backoff+jitter) → Hub/SymbolEngine (dedupe by aggId, gap count, book sync) → 100 ms batch → /ws → Zustand store → canvas/charts`

* Binance now splits futures sockets: `/public/stream` (depth) and `/market/stream` (aggTrade, kline, markPrice, forceOrder, miniTicker). Two shared upstream connections; streams are SUBSCRIBEd/UNSUBSCRIBEd per symbol with refcounts.
* Footprint: REST `aggTrades` backfill (last `FOOTPRINT_BACKFILL_TRADES`) contiguous into the live stream. Live trades arriving during backfill/reconnect-recovery are buffered, then replayed in id order. Coverage start is shown in the UI.
* Delta convention: `m=true` (buyer is maker) → aggressive SELL → bid volume; `m=false` → aggressive BUY → ask volume. Delta = ask − bid.
* Order book: MBP only. Binance sync procedure (buffer → snapshot → `U ≤ lastUpdateId ≤ u` → `pu == prev u`, else resync).
* Upper-panel Delta/CVD bars come from kline taker-buy volume (real aggressor data, full 500-candle history); footprint delta comes from executed trades.
* LIVE requires: socket open + snapshot loaded + both Binance upstreams connected + a market event for the selected symbol < 5 s old.

## API
`GET /api/health` (feed truth) · `/api/symbols` (exchange metadata: tick/step/min notional) · `/api/tickers` · `/api/liquidations` (`{events, diag}`) ·
`/api/diagnostics` · `/api/footprint?symbol=&interval=&group=` (active symbols only).

### `/ws` protocol (JSON)
Client→server: `{"op":"subscribe","symbol":"BTCUSDT","interval":"1m","group":1}` · `{"op":"ping"}` (20 ops/10 s limit).
Server→client: `hello`, `snapshot` (klines, footprint levels `[level,bid,ask]`, book, large trades, coverage_start_ms),
`batch` (`trades:[aggId,ts,price,qty,buyerIsMaker,tickLevel]`, `large`, `book`, `sent_ms`), `kline`, `status` (1 Hz metrics),
`liq`, `resync` (client must re-snapshot: sent after upstream reconnect or slow-client drop), `error`, `pong`.

## Tests
```bash
cd backend && .venv/bin/pytest -m "not live"   # unit (footprint, orderbook, backoff)
cd backend && .venv/bin/pytest -m live -s      # REAL Binance: raw-vs-calculated, symbol switch, forced reconnect, 2 clients
cd frontend && npx vitest run
```

## Scope / known limitations (honest status)
* **Implemented:** Phase 1 (live pipeline, footprint modes Bid×Ask/Volume/Delta/Delta+Vol/Imbalance incl. diagonal+stacked, POC, grouping, intervals, candles+volume, delta/CVD, order book, speed of tape, large trades, liquidations, mark/funding, diagnostics, TimescaleDB schema + batched trade writer, Docker files).
* **Not implemented (Phases 2–4):** liquidity heatmap, absorption, volume/market profile, replay, backtesting, pattern builder, scanner UI (`/api/tickers` feed exists), alerts, paper trading, indicators/drawing tools, saved layouts, resizable panels, options module. Live execution does not exist.
* Footprint history is limited to the last ~20k aggTrades per symbol (Binance REST has no deeper cheap access; bulk data.binance.vision is a Phase 3 source). Earlier candles are blank, never synthesised.
* CVD in the lower panel is continuous over the loaded 500 klines, not session-reset (no reset config yet).
* Latency exchange→backend uses local vs exchange clocks; clock skew affects it.
* Docker Compose was written but **not run**: the Docker daemon / compose plugin were unavailable in the build environment. DB persistence code path is also untested against a real Postgres for the same reason.
* No auth (architecture hook only: rate-limited WS, CORS allow-list, no secrets needed for public market data).

## Liquidation intelligence (bottom panel -> Liquidations)
Source: Binance `!forceOrder@arr` through the existing shared market upstream (no extra socket). Backend `core/liquidations.py` validates,
normalises (SELL = LONG liquidated, BUY = SHORT liquidated; notional = avg fill price x filled qty), dedupes and keeps a bounded history (5000).
The WS sends `liq` per event, `liq_init` (history) on connect, and counters inside `status`. Frontend `lib/liq.ts` holds stats/heatmap/cluster maths.
Tabs: Feed (search/side/min-notional/sort/pause/clear/history size), Heatmap (price x time, 1m-4h, price bin, zoom/scroll), Clusters (configurable, click = highlight on chart),
Diagnostics (feed state: backend down / upstream down / processing errors / no events yet / connected idle / live). Chart overlays: Liq, Large, Zones, Clusters.
**Limits:** Binance sends at most one snapshot per symbol per second, so only the latest liquidation per second is observable. Everything is
*observed events since the backend started* (history is in memory, lost on backend restart), never exchange-wide totals. Clusters are groups of observed events, not liquidity pools or stop zones.
