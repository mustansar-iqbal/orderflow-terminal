# AI Trading Intelligence - offline demo (dashboard + MP4)

Offline, deterministic demo of the 7-agent analysis pipeline over **synthetic BTCUSDT data** and a **mock model provider**.
Nothing here touches Bedrock, AWS, any model API, Binance, the trading terminal (8010), the AI service (8100) or any exchange.

## Run

```bash
cd <repo root>
PYTHONDONTWRITEBYTECODE=1 ai/.venv/bin/python ai/demo/runner.py   # regenerates ai/demo/web/data.js (real pipeline + mock provider, ~1 s)
python3 ai/demo/serve.py 8765                                      # http://127.0.0.1:8765/index.html  (loopback only; refuses 8010/8100)
```

Re-record the video (needs `serve.py` running; one-time: `python3 -m venv ai/demo/.tools && ai/demo/.tools/bin/pip install playwright==1.56.0 imageio-ffmpeg`):

```bash
ai/demo/.tools/bin/python ai/demo/record.py 8765    # -> ai/demo/output/ai_agents_workflow_demo.mp4 (headless Chromium + CDP screencast + ffmpeg)
```

Self-check: `PYTHONDONTWRITEBYTECODE=1 ai/.venv/bin/python ai/demo/verify.py` (see "Verification" below).

## Architecture

```
synth.py          generated BTCUSDT candles / footprint / book / liquidations (formulas, no randomness, no clock)
   |  served through the AI test-suite's fake terminal (httpx.MockTransport, no sockets)
runner.py  ->  REAL collect_snapshot  ->  REAL evidence packets  ->  REAL run_analysis(...)  <-  mock_provider.MockProvider (LLMProvider)
   |                                        4 analysts || -> bull || bear -> synthesize_debate -> trader -> direction / conflict gates
web/data.js       serialised run (reports, executions, validators, gates, observed concurrency)
web/index.html + app.js + views.js   dashboard replaying data.js (no fetch/XHR/WebSocket; CSP `connect-src 'none'`)
record.py         drives the real buttons of the dashboard, records 1920x1080 -> MP4
```

The mock sits exactly at the provider boundary (`orderflow_ai.providers.base.LLMProvider`), so everything above it is the production code path.

| Real code executed (read-only imports, nothing modified) | Mocked / simulated |
|---|---|
| `collector.collect_snapshot`, parsers, footprint coverage rules (verified / incomplete / unverified) | The market data itself (synthetic, generated) and the terminal (in-process fake transport) |
| `evidence.*` packets, `role_source_ids`, `preflight`, `snapshot_quality` | The seven model replies (`MockProvider`: pure functions of the packet text, so quoted numbers are really in the agent's input) |
| `agents.run_agent` + `check_report`: Pydantic schemas, source-id permission, metric-claim guard, unsupported-number guard, structure/orderflow/trader checks | Per-agent latency and tokens (fixed numbers, labelled "simulated") |
| `analysis.run_analysis`: thread-pool parallelism (4 analysts, then bull+bear), `synthesize_debate`, `_direction_gate`, `_conflict_gate` | Dashboard RSI / ATR / 24h change (display only; agents never see them) |
| `analysis_schemas` (incl. `TraderProposal` geometry rules) | Animation timing |

## Scenarios (all deterministic)

| | Data | Outcome |
|---|---|---|
| A Bullish | uptrend, ask-heavy verified footprint, bid-heavy book | all analysts bullish -> bull HIGH -> trader LONG, all gates pass -> **LONG** |
| B Bearish | downtrend, bid-heavy footprint, ask-heavy book | **SHORT** |
| C Insufficient evidence | flat, footprint unverified (aggTrade id gaps), no order book | orderflow `insufficient_data`; the mock trader over-reaches with LONG; the real direction gate withholds it -> **WAIT** (fail-closed) |

The TraderProposal schema has no probability / confidence-percentage field, so "confidence" in the UI is the ordinal researcher conviction.

## Safety

* `runner.py` blocks every socket call while generating and asserts that `boto3` / `botocore` are never imported; counters for Bedrock, AWS, external model, live market, trading requests and sockets are exported and asserted `== 0`.
* The page wraps `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon` (each throws and counts) and counts non-same-origin resources; the CSP forbids connections. The count is shown live in the footer.
* No production file is modified; everything lives in `ai/demo/`. No credentials, no order endpoints.

## Verification

`verify.py` checks that the protected files are unchanged against `demo/ai-guard-demo/baseline.txt`, that ports 8010/8100 are not in use by the demo, and that `data.js` regenerates byte-identically.
