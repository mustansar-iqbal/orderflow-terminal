window.DEMO_DATA = {
 "scenarios": {
  "A": {
   "key": "A",
   "title": "Bullish setup",
   "overview": {
    "last": 61250.3,
    "change_24h_pct": 3.35,
    "volume_24h_btc": 7345.1,
    "atr14_15m": 148.5,
    "rsi14_15m": 66.7,
    "timeframe": "15m (snapshot: 7 timeframes)",
    "spark": [
     60641.2,
     60729.5,
     60719.3,
     60656.4,
     60663.7,
     60761.2,
     60836.9,
     60810.6,
     60751.6,
     60777.1,
     60880.5,
     60941.1,
     60900.9,
     60849.6,
     60893.1,
     60998.5,
     61042.1,
     60990.8,
     60950.5,
     61011.0,
     61114.4,
     61140.0,
     61081.1,
     61054.7,
     61130.3,
     61227.9,
     61235.2,
     61172.4,
     61162.1,
     61250.3
    ],
    "ohlc15": [
     [
      60553.1,
      60687.7,
      60506.6,
      60641.2
     ],
     [
      60641.2,
      60787.6,
      60583.1,
      60729.5
     ],
     [
      60729.5,
      60764.4,
      60684.4,
      60719.3
     ],
     [
      60719.3,
      60765.8,
      60609.9,
      60656.4
     ],
     [
      60656.4,
      60721.8,
      60598.3,
      60663.7
     ],
     [
      60663.7,
      60796.1,
      60628.8,
      60761.2
     ],
     [
      60761.2,
      60883.4,
      60714.7,
      60836.9
     ],
     [
      60836.9,
      60895.0,
      60752.5,
      60810.6
     ],
     [
      60810.6,
      60845.5,
      60716.7,
      60751.6
     ],
     [
      60751.6,
      60823.6,
      60705.1,
      60777.1
     ],
     [
      60777.1,
      60938.6,
      60719.0,
      60880.5
     ],
     [
      60880.5,
      60976.0,
      60845.6,
      60941.1
     ],
     [
      60941.1,
      60987.6,
      60854.4,
      60900.9
     ],
     [
      60900.9,
      60959.0,
      60791.5,
      60849.6
     ],
     [
      60849.6,
      60928.0,
      60814.7,
      60893.1
     ],
     [
      60893.1,
      61045.0,
      60846.6,
      60998.5
     ],
     [
      60998.5,
      61100.2,
      60940.4,
      61042.1
     ],
     [
      61042.1,
      61077.0,
      60955.9,
      60990.8
     ],
     [
      60990.8,
      61037.3,
      60904.0,
      60950.5
     ],
     [
      60950.5,
      61069.1,
      60892.4,
      61011.0
     ],
     [
      61011.0,
      61149.3,
      60976.1,
      61114.4
     ],
     [
      61114.4,
      61186.5,
      61067.9,
      61140.0
     ],
     [
      61140.0,
      61198.1,
      61023.0,
      61081.1
     ],
     [
      61081.1,
      61116.0,
      61019.8,
      61054.7
     ],
     [
      61054.7,
      61176.8,
      61008.2,
      61130.3
     ],
     [
      61130.3,
      61286.0,
      61072.2,
      61227.9
     ],
     [
      61227.9,
      61270.1,
      61193.0,
      61235.2
     ],
     [
      61235.2,
      61281.7,
      61125.9,
      61172.4
     ],
     [
      61172.4,
      61230.5,
      61104.0,
      61162.1
     ],
     [
      61162.1,
      61285.2,
      61127.2,
      61250.3
     ]
    ]
   },
   "snapshot_id": "snap_demo_A",
   "decision_time": "2026-11-25T10:07:30+00:00",
   "status": "COMPLETE",
   "wait_reasons": [],
   "model_calls_counted_by_pipeline": 7,
   "agents": {
    "trend": {
     "name": "trend",
     "title": "Trend Analyst",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "candles:15m",
       "candles:1h",
       "candles:4h"
      ],
      "incomplete": [],
      "unverified": []
     },
     "latency_ms_simulated": 1420,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "direction": "bullish",
      "trend_strength": "strong",
      "timeframe_alignment": "aligned",
      "supporting_evidence": [
       {
        "claim": "4h closes moved 13.9% across the last 24 candles (bullish)",
        "source": "candles:4h"
       },
       {
        "claim": "1h closes are bullish across the last 24 candles",
        "source": "candles:1h"
       }
      ],
      "contradicting_evidence": [],
      "data_quality": {
       "level": "good",
       "issues": []
      },
      "reasoning_summary": "Higher timeframes read bullish: 4h bullish, 1h bullish, 15m bullish; alignment is aligned."
     },
     "facts": {
      "4h change over 24 candles (%)": 13.9,
      "1h bias": "bullish",
      "15m bias": "bullish",
      "last 4h close": 60645.6
     },
     "input_sha256": "4bb64a68285d8b40",
     "input_chars": 6130,
     "input_summary": [
      "6,104 chars of JSON; snapshot_id snap_demo_A...; decision_time 2026-11-25T10:07:30Z",
      "closed candles: 4hx29, 1hx29, 15mx29"
     ],
     "observed_concurrent_calls_at_start": 1,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      }
     ]
    },
    "structure": {
     "name": "structure",
     "title": "Structure Analyst",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "candles:1m",
       "candles:2m",
       "candles:3m",
       "candles:5m",
       "candles:15m"
      ],
      "incomplete": [],
      "unverified": []
     },
     "latency_ms_simulated": 1710,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "structure_bias": "bullish",
      "market_condition": "trending",
      "events": [
       {
        "kind": "BOS",
        "direction": "bullish",
        "timeframe": "15m",
        "level": 61286.0,
        "candle_open_time": "2026-11-25T09:00:00Z"
       }
      ],
      "zones": [
       {
        "kind": "support",
        "timeframe": "15m",
        "low": 60892.4,
        "high": 60907.4
       }
      ],
      "invalidation_levels": [
       60892.4
      ],
      "supporting_evidence": [
       {
        "claim": "15m break of structure above 61286.0",
        "source": "candles:15m"
       },
       {
        "claim": "5m swings confirm the same direction",
        "source": "candles:5m"
       }
      ],
      "contradicting_evidence": [],
      "data_quality": {
       "level": "good",
       "issues": []
      },
      "reasoning_summary": "Confirmed 15m BOS bullish; the opposite swing extreme is the invalidation level."
     },
     "facts": {
      "15m swing high (last 12)": 61286.0,
      "15m swing low (last 12)": 60892.4,
      "bias": "bullish"
     },
     "input_sha256": "343c2efb99cce58d",
     "input_chars": 9825,
     "input_summary": [
      "9,799 chars of JSON; snapshot_id snap_demo_A...; decision_time 2026-11-25T10:07:30Z",
      "closed candles: 1mx29, 2mx29, 3mx29, 5mx29, 15mx29"
     ],
     "observed_concurrent_calls_at_start": 2,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      }
     ]
    },
    "orderflow": {
     "name": "orderflow",
     "title": "Orderflow Analyst",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "fp_verified:1m",
       "fp_verified:5m",
       "fp_verified:15m",
       "price:last",
       "price:mark",
       "funding",
       "book"
      ],
      "incomplete": [
       "liquidations"
      ],
      "unverified": []
     },
     "latency_ms_simulated": 1330,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "directional_bias": "bullish",
      "reliable_evidence": [
       {
        "claim": "latest verified 5m candle delta 18.416; 5 of 5 verified 5m candles have positive delta",
        "source": "fp_verified:5m"
       },
       {
        "claim": "top-10 book imbalance 0.34",
        "source": "book"
       }
      ],
      "incomplete_evidence": [
       {
        "claim": "one observed liquidation event; observed-only feed, informational context only",
        "source": "liquidations"
       }
      ],
      "unverified_evidence": [],
      "missing_data": [
       "historical L2 does not exist",
       "indicators (RSI, EMA, ADX, ATR) are not in the snapshot"
      ],
      "data_quality": {
       "level": "good",
       "issues": []
      },
      "reasoning_summary": "Verified footprint and the live book agree: orderflow is bullish. Liquidations are context only."
     },
     "facts": {
      "verified 5m deltas": [
       41.763,
       39.686,
       27.614,
       18.274,
       18.416
      ],
      "book imbalance top10": 0.34,
      "reliable ids": [
       "fp_verified:1m",
       "fp_verified:5m",
       "fp_verified:15m",
       "price:last",
       "price:mark",
       "funding",
       "book"
      ],
      "unverified ids": []
     },
     "input_sha256": "ff7e2a99df967f66",
     "input_chars": 5129,
     "input_summary": [
      "5,103 chars of JSON; snapshot_id snap_demo_A...; decision_time 2026-11-25T10:07:30Z",
      "footprint coverage: 1m v29/i0/u0, 5m v29/i0/u0, 15m v29/i0/u0"
     ],
     "observed_concurrent_calls_at_start": 3,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      }
     ]
    },
    "momentum": {
     "name": "momentum",
     "title": "Momentum Analyst",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "candles:1m",
       "candles:2m",
       "candles:3m",
       "candles:5m",
       "candles:15m",
       "candles:1h",
       "candles:4h",
       "price:last",
       "price:mark",
       "funding",
       "book"
      ],
      "incomplete": [
       "liquidations"
      ],
      "unverified": []
     },
     "latency_ms_simulated": 1180,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "momentum": "bullish",
      "volatility_regime": "normal",
      "overextension": "none",
      "indicators_unavailable": [
       "RSI",
       "EMA",
       "ADX",
       "ATR"
      ],
      "supporting_evidence": [
       {
        "claim": "15m and 5m closes both read bullish",
        "source": "candles:15m"
       },
       {
        "claim": "last price is consistent with the 5m close sequence",
        "source": "price:last"
       }
      ],
      "contradicting_evidence": [],
      "data_quality": {
       "level": "good",
       "issues": []
      },
      "reasoning_summary": "Momentum is bullish on 15m and 5m; no overextension on 1h. Indicators are not in the snapshot."
     },
     "facts": {
      "15m change over 20 (%)": 0.63,
      "5m change over 20 (%)": 0.2,
      "1h change over 24 (%)": 2.98
     },
     "input_sha256": "47c1337c7f38a09a",
     "input_chars": 14715,
     "input_summary": [
      "14,689 chars of JSON; snapshot_id snap_demo_A...; decision_time 2026-11-25T10:07:30Z",
      "closed candles: 1mx29, 2mx29, 3mx29, 5mx29, 15mx29, 1hx29, 4hx29"
     ],
     "observed_concurrent_calls_at_start": 4,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      }
     ]
    },
    "bull": {
     "name": "bull",
     "title": "Bull Researcher",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "fp_verified:1m",
       "candles:5m",
       "fp_verified:5m",
       "candles:15m",
       "fp_verified:15m",
       "candles:1h",
       "candles:4h",
       "price:last",
       "price:mark",
       "funding",
       "book"
      ],
      "incomplete": [
       "liquidations"
      ],
      "unverified": []
     },
     "latency_ms_simulated": 2140,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "side": "bull",
      "thesis": "Constructive case: trend, structure, orderflow, momentum point bullish.",
      "conviction": "high",
      "evidence": [
       {
        "claim": "trend analyst reads bullish",
        "source": "analyst:trend"
       },
       {
        "claim": "structure analyst reads bullish",
        "source": "analyst:structure"
       },
       {
        "claim": "orderflow analyst reads bullish",
        "source": "analyst:orderflow"
       },
       {
        "claim": "momentum analyst reads bullish",
        "source": "analyst:momentum"
       }
      ],
      "required_conditions": [
       "orderflow stays bullish on verified footprint",
       "price holds the structure invalidation level"
      ],
      "invalidation_conditions": [
       "price closes below 60892.4"
      ],
      "opposing_evidence_challenged": [
       "bear case lacks orderflow and structure support"
      ],
      "missing_or_unreliable_data": [
       "indicators are not in the snapshot",
       "liquidations are observed-only and incomplete"
      ],
      "data_quality": {
       "level": "good",
       "issues": []
      }
     },
     "facts": {
      "analyst votes": {
       "trend": "bullish",
       "structure": "bullish",
       "orderflow": "bullish",
       "momentum": "bullish"
      },
      "supporting analysts": [
       "trend",
       "structure",
       "orderflow",
       "momentum"
      ],
      "conviction (rule: >=3 votes high, 2 moderate, else low)": "high"
     },
     "input_sha256": "83c64f343fd5d911",
     "input_chars": 13129,
     "input_summary": [
      "13,103 chars of JSON; snapshot_id snap_demo_A...; decision_time 2026-11-25T10:07:30Z",
      "closed candles: 5mx24, 15mx24, 1hx24, 4hx12",
      "+ the four analyst reports (orderflow: only source-checked reliable_evidence)"
     ],
     "observed_concurrent_calls_at_start": 1,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      }
     ]
    },
    "bear": {
     "name": "bear",
     "title": "Bear Researcher",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "fp_verified:1m",
       "candles:5m",
       "fp_verified:5m",
       "candles:15m",
       "fp_verified:15m",
       "candles:1h",
       "candles:4h",
       "price:last",
       "price:mark",
       "funding",
       "book"
      ],
      "incomplete": [
       "liquidations"
      ],
      "unverified": []
     },
     "latency_ms_simulated": 2080,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "side": "bear",
      "thesis": "Weak bear case: no analyst points bearish.",
      "conviction": "low",
      "evidence": [
       {
        "claim": "no analyst supports this side",
        "source": "analyst:trend"
       }
      ],
      "required_conditions": [
       "a verified orderflow shift in this direction"
      ],
      "invalidation_conditions": [
       "price closes above 60892.4"
      ],
      "opposing_evidence_challenged": [],
      "missing_or_unreliable_data": [
       "indicators are not in the snapshot",
       "liquidations are observed-only and incomplete"
      ],
      "data_quality": {
       "level": "good",
       "issues": []
      }
     },
     "facts": {
      "analyst votes": {
       "trend": "bullish",
       "structure": "bullish",
       "orderflow": "bullish",
       "momentum": "bullish"
      },
      "supporting analysts": [],
      "conviction (rule: >=3 votes high, 2 moderate, else low)": "low"
     },
     "input_sha256": "83c64f343fd5d911",
     "input_chars": 13129,
     "input_summary": [
      "13,103 chars of JSON; snapshot_id snap_demo_A...; decision_time 2026-11-25T10:07:30Z",
      "closed candles: 5mx24, 15mx24, 1hx24, 4hx12",
      "+ the four analyst reports (orderflow: only source-checked reliable_evidence)"
     ],
     "observed_concurrent_calls_at_start": 2,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      }
     ]
    },
    "trader": {
     "name": "trader",
     "title": "Trader",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "fp_verified:1m",
       "candles:5m",
       "fp_verified:5m",
       "candles:15m",
       "fp_verified:15m",
       "candles:1h",
       "candles:4h",
       "price:last",
       "price:mark",
       "funding",
       "book"
      ],
      "incomplete": [
       "liquidations"
      ],
      "unverified": []
     },
     "latency_ms_simulated": 2460,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "decision": "LONG",
      "entry_low": 61238.3,
      "entry_high": 61250.3,
      "stop_loss": 60892.4,
      "take_profits": [
       61787.2,
       62145.1
      ],
      "setup_expiry_minutes": 30,
      "rationale": "Proposal follows the stronger researcher; stop sits at the structure invalidation level.",
      "supporting_evidence": [
       {
        "claim": "structure analyst reads the same direction",
        "source": "analyst:structure"
       },
       {
        "claim": "researcher with the higher conviction backs the proposal",
        "source": "researcher:bull"
       }
      ],
      "contradicting_evidence": [],
      "bull_bear_disagreement": "bull high vs bear low; stronger side: bull",
      "missing_data_and_limitations": [
       "indicators are not in the snapshot",
       "single snapshot opinion only"
      ],
      "no_trade_reason": null
     },
     "facts": {
      "stronger side": "bull",
      "orderflow bias": "bullish",
      "overreach switch (mock behaviour, scenario C)": false,
      "last": 61250.3
     },
     "input_sha256": "bb76b619bf6a0bb5",
     "input_chars": 14818,
     "input_summary": [
      "14,792 chars of JSON; snapshot_id snap_demo_A...; decision_time 2026-11-25T10:07:30Z",
      "closed candles: 5mx24, 15mx24, 1hx24, 4hx12",
      "+ the four analyst reports (orderflow: only source-checked reliable_evidence); + both theses and the code-built debate"
     ],
     "observed_concurrent_calls_at_start": 1,
     "withheld_audit_only": null,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      },
      {
       "rule": "direction gate: orderflow bias must match the proposal",
       "result": "passed",
       "detail": null
      },
      {
       "rule": "conflict gate: other analysts / opposing researcher must not contradict",
       "result": "passed",
       "detail": null
      }
     ]
    }
   },
   "debate": {
    "bull_conviction": "high",
    "bear_conviction": "low",
    "stronger_side": "bull",
    "disagreements": [
     "bull: Constructive case: trend, structure, orderflow, momentum point bullish.",
     "bear: Weak bear case: no analyst points bearish."
    ],
    "shared_limitations": [
     "indicators are not in the snapshot",
     "liquidations are observed-only and incomplete"
    ]
   },
   "data_quality": {
    "timeframes": [
     {
      "timeframe": "1m",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 29,
      "footprint_incomplete": 0,
      "footprint_unverified": 0,
      "footprint_id_gaps": 0,
      "footprint_missing_buckets": 0
     },
     {
      "timeframe": "2m",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 29,
      "footprint_incomplete": 0,
      "footprint_unverified": 0,
      "footprint_id_gaps": 0,
      "footprint_missing_buckets": 0
     },
     {
      "timeframe": "3m",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 29,
      "footprint_incomplete": 0,
      "footprint_unverified": 0,
      "footprint_id_gaps": 0,
      "footprint_missing_buckets": 0
     },
     {
      "timeframe": "5m",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 29,
      "footprint_incomplete": 0,
      "footprint_unverified": 0,
      "footprint_id_gaps": 0,
      "footprint_missing_buckets": 0
     },
     {
      "timeframe": "15m",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 29,
      "footprint_incomplete": 0,
      "footprint_unverified": 0,
      "footprint_id_gaps": 0,
      "footprint_missing_buckets": 0
     },
     {
      "timeframe": "1h",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 29,
      "footprint_incomplete": 0,
      "footprint_unverified": 0,
      "footprint_id_gaps": 0,
      "footprint_missing_buckets": 0
     },
     {
      "timeframe": "4h",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 29,
      "footprint_incomplete": 0,
      "footprint_unverified": 0,
      "footprint_id_gaps": 0,
      "footprint_missing_buckets": 0
     }
    ],
    "last_price_available": true,
    "order_book_available": true,
    "liquidations_available": true,
    "feed_ok": true,
    "snapshot_errors": [],
    "notes": [
     "funding is latest-only, no history",
     "observed-only: Binance pushes at most one liquidation snapshot per symbol per second, so this is not a complete record",
     "memory-only: the terminal loses all events on restart; when observation began is not exposed"
    ]
   },
   "limitations": [
    "funding is latest-only, no history",
    "observed-only: Binance pushes at most one liquidation snapshot per symbol per second, so this is not a complete record",
    "memory-only: the terminal loses all events on restart; when observation began is not exposed",
    "0 unverified and 0 incomplete footprint candles were withheld from or labelled in directional evidence",
    "outputs are opinions on one snapshot, not trade approvals"
   ],
   "preflight": [],
   "parallel": {
    "analysts_max_observed_concurrency": 4,
    "researchers_max_observed_concurrency": 2,
    "bull_bear_input_identical": true
   },
   "terminal_paths_hit_on_fake_transport": [
    "/api/footprint",
    "/api/health",
    "/api/klines",
    "/api/liquidations"
   ],
   "fake_terminal_requests": 16,
   "snapshot_errors": [],
   "trader_decision": "LONG",
   "final": "LONG",
   "system_prompts_head": {
    "trend": "ROLE:trend\nYou are one agent in a BTCUSDT Binance USDM Futur",
    "structure": "ROLE:structure\nYou are one agent in a BTCUSDT Binance USDM F",
    "orderflow": "ROLE:orderflow\nYou are one agent in a BTCUSDT Binance USDM F",
    "momentum": "ROLE:momentum\nYou are one agent in a BTCUSDT Binance USDM Fu",
    "bull": "ROLE:bull\nYou are one agent in a BTCUSDT Binance USDM Future",
    "bear": "ROLE:bear\nYou are one agent in a BTCUSDT Binance USDM Future",
    "trader": "ROLE:trader\nYou are one agent in a BTCUSDT Binance USDM Futu"
   },
   "overreach_mock": false
  },
  "B": {
   "key": "B",
   "title": "Bearish setup",
   "overview": {
    "last": 58420.6,
    "change_24h_pct": -3.38,
    "volume_24h_btc": 7345.1,
    "atr14_15m": 148.3,
    "rsi14_15m": 28.2,
    "timeframe": "15m (snapshot: 7 timeframes)",
    "spark": [
     59029.5,
     59075.8,
     59023.6,
     58918.7,
     58884.0,
     58939.5,
     58973.2,
     58904.9,
     58803.9,
     58787.4,
     58848.8,
     58867.4,
     58785.2,
     58691.9,
     58693.4,
     58756.8,
     58758.4,
     58665.1,
     58582.8,
     58601.3,
     58662.7,
     58646.3,
     58545.4,
     58477.0,
     58510.6,
     58566.2,
     58531.5,
     58426.7,
     58374.4,
     58420.6
    ],
    "ohlc15": [
     [
      58983.4,
      59076.0,
      58936.9,
      59029.5
     ],
     [
      59029.5,
      59133.9,
      58971.4,
      59075.8
     ],
     [
      59075.8,
      59110.7,
      58988.7,
      59023.6
     ],
     [
      59023.6,
      59070.1,
      58872.2,
      58918.7
     ],
     [
      58918.7,
      58976.8,
      58825.9,
      58884.0
     ],
     [
      58884.0,
      58974.4,
      58849.1,
      58939.5
     ],
     [
      58939.5,
      59019.7,
      58893.0,
      58973.2
     ],
     [
      58973.2,
      59031.3,
      58846.8,
      58904.9
     ],
     [
      58904.9,
      58939.8,
      58769.0,
      58803.9
     ],
     [
      58803.9,
      58850.4,
      58740.9,
      58787.4
     ],
     [
      58787.4,
      58906.9,
      58729.3,
      58848.8
     ],
     [
      58848.8,
      58902.3,
      58813.9,
      58867.4
     ],
     [
      58867.4,
      58913.9,
      58738.7,
      58785.2
     ],
     [
      58785.2,
      58843.3,
      58633.8,
      58691.9
     ],
     [
      58691.9,
      58728.3,
      58657.0,
      58693.4
     ],
     [
      58693.4,
      58803.3,
      58646.9,
      58756.8
     ],
     [
      58756.8,
      58816.5,
      58698.7,
      58758.4
     ],
     [
      58758.4,
      58793.3,
      58630.2,
      58665.1
     ],
     [
      58665.1,
      58711.6,
      58536.3,
      58582.8
     ],
     [
      58582.8,
      58659.4,
      58524.7,
      58601.3
     ],
     [
      58601.3,
      58697.6,
      58566.4,
      58662.7
     ],
     [
      58662.7,
      58709.2,
      58599.8,
      58646.3
     ],
     [
      58646.3,
      58704.4,
      58487.3,
      58545.4
     ],
     [
      58545.4,
      58580.3,
      58442.1,
      58477.0
     ],
     [
      58477.0,
      58557.1,
      58430.5,
      58510.6
     ],
     [
      58510.6,
      58624.3,
      58452.5,
      58566.2
     ],
     [
      58566.2,
      58601.1,
      58496.6,
      58531.5
     ],
     [
      58531.5,
      58578.0,
      58380.2,
      58426.7
     ],
     [
      58426.7,
      58484.8,
      58316.3,
      58374.4
     ],
     [
      58374.4,
      58455.5,
      58339.5,
      58420.6
     ]
    ]
   },
   "snapshot_id": "snap_demo_B",
   "decision_time": "2026-11-25T10:07:30+00:00",
   "status": "COMPLETE",
   "wait_reasons": [],
   "model_calls_counted_by_pipeline": 7,
   "agents": {
    "trend": {
     "name": "trend",
     "title": "Trend Analyst",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "candles:15m",
       "candles:1h",
       "candles:4h"
      ],
      "incomplete": [],
      "unverified": []
     },
     "latency_ms_simulated": 1420,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "direction": "bearish",
      "trend_strength": "strong",
      "timeframe_alignment": "aligned",
      "supporting_evidence": [
       {
        "claim": "4h closes moved -12.1% across the last 24 candles (bearish)",
        "source": "candles:4h"
       },
       {
        "claim": "1h closes are bearish across the last 24 candles",
        "source": "candles:1h"
       }
      ],
      "contradicting_evidence": [],
      "data_quality": {
       "level": "good",
       "issues": []
      },
      "reasoning_summary": "Higher timeframes read bearish: 4h bearish, 1h bearish, 15m bearish; alignment is aligned."
     },
     "facts": {
      "4h change over 24 candles (%)": -12.11,
      "1h bias": "bearish",
      "15m bias": "bearish",
      "last 4h close": 58487.9
     },
     "input_sha256": "e283031cb2bd7702",
     "input_chars": 6130,
     "input_summary": [
      "6,104 chars of JSON; snapshot_id snap_demo_B...; decision_time 2026-11-25T10:07:30Z",
      "closed candles: 4hx29, 1hx29, 15mx29"
     ],
     "observed_concurrent_calls_at_start": 1,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      }
     ]
    },
    "structure": {
     "name": "structure",
     "title": "Structure Analyst",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "candles:1m",
       "candles:2m",
       "candles:3m",
       "candles:5m",
       "candles:15m"
      ],
      "incomplete": [],
      "unverified": []
     },
     "latency_ms_simulated": 1710,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "structure_bias": "bearish",
      "market_condition": "trending",
      "events": [
       {
        "kind": "BOS",
        "direction": "bearish",
        "timeframe": "15m",
        "level": 58316.3,
        "candle_open_time": "2026-11-25T09:45:00Z"
       }
      ],
      "zones": [
       {
        "kind": "resistance",
        "timeframe": "15m",
        "low": 58778.3,
        "high": 58793.3
       }
      ],
      "invalidation_levels": [
       58793.3
      ],
      "supporting_evidence": [
       {
        "claim": "15m break of structure below 58316.3",
        "source": "candles:15m"
       },
       {
        "claim": "5m swings confirm the same direction",
        "source": "candles:5m"
       }
      ],
      "contradicting_evidence": [],
      "data_quality": {
       "level": "good",
       "issues": []
      },
      "reasoning_summary": "Confirmed 15m BOS bearish; the opposite swing extreme is the invalidation level."
     },
     "facts": {
      "15m swing high (last 12)": 58793.3,
      "15m swing low (last 12)": 58316.3,
      "bias": "bearish"
     },
     "input_sha256": "f8a94629494e2e0b",
     "input_chars": 9825,
     "input_summary": [
      "9,799 chars of JSON; snapshot_id snap_demo_B...; decision_time 2026-11-25T10:07:30Z",
      "closed candles: 1mx29, 2mx29, 3mx29, 5mx29, 15mx29"
     ],
     "observed_concurrent_calls_at_start": 2,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      }
     ]
    },
    "orderflow": {
     "name": "orderflow",
     "title": "Orderflow Analyst",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "fp_verified:1m",
       "fp_verified:5m",
       "fp_verified:15m",
       "price:last",
       "price:mark",
       "funding",
       "book"
      ],
      "incomplete": [
       "liquidations"
      ],
      "unverified": []
     },
     "latency_ms_simulated": 1330,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "directional_bias": "bearish",
      "reliable_evidence": [
       {
        "claim": "latest verified 5m candle delta -18.416; 0 of 5 verified 5m candles have positive delta",
        "source": "fp_verified:5m"
       },
       {
        "claim": "top-10 book imbalance -0.36",
        "source": "book"
       }
      ],
      "incomplete_evidence": [
       {
        "claim": "one observed liquidation event; observed-only feed, informational context only",
        "source": "liquidations"
       }
      ],
      "unverified_evidence": [],
      "missing_data": [
       "historical L2 does not exist",
       "indicators (RSI, EMA, ADX, ATR) are not in the snapshot"
      ],
      "data_quality": {
       "level": "good",
       "issues": []
      },
      "reasoning_summary": "Verified footprint and the live book agree: orderflow is bearish. Liquidations are context only."
     },
     "facts": {
      "verified 5m deltas": [
       -41.763,
       -39.688,
       -27.614,
       -18.274,
       -18.416
      ],
      "book imbalance top10": -0.36,
      "reliable ids": [
       "fp_verified:1m",
       "fp_verified:5m",
       "fp_verified:15m",
       "price:last",
       "price:mark",
       "funding",
       "book"
      ],
      "unverified ids": []
     },
     "input_sha256": "4e1cdf1a80518465",
     "input_chars": 5136,
     "input_summary": [
      "5,110 chars of JSON; snapshot_id snap_demo_B...; decision_time 2026-11-25T10:07:30Z",
      "footprint coverage: 1m v29/i0/u0, 5m v29/i0/u0, 15m v29/i0/u0"
     ],
     "observed_concurrent_calls_at_start": 3,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      }
     ]
    },
    "momentum": {
     "name": "momentum",
     "title": "Momentum Analyst",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "candles:1m",
       "candles:2m",
       "candles:3m",
       "candles:5m",
       "candles:15m",
       "candles:1h",
       "candles:4h",
       "price:last",
       "price:mark",
       "funding",
       "book"
      ],
      "incomplete": [
       "liquidations"
      ],
      "unverified": []
     },
     "latency_ms_simulated": 1180,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "momentum": "bearish",
      "volatility_regime": "normal",
      "overextension": "none",
      "indicators_unavailable": [
       "RSI",
       "EMA",
       "ADX",
       "ATR"
      ],
      "supporting_evidence": [
       {
        "claim": "15m and 5m closes both read bearish",
        "source": "candles:15m"
       },
       {
        "claim": "last price is consistent with the 5m close sequence",
        "source": "price:last"
       }
      ],
      "contradicting_evidence": [],
      "data_quality": {
       "level": "good",
       "issues": []
      },
      "reasoning_summary": "Momentum is bearish on 15m and 5m; no overextension on 1h. Indicators are not in the snapshot."
     },
     "facts": {
      "15m change over 20 (%)": -0.7,
      "5m change over 20 (%)": -0.24,
      "1h change over 24 (%)": -3.47
     },
     "input_sha256": "965597d6db3ac27b",
     "input_chars": 14706,
     "input_summary": [
      "14,680 chars of JSON; snapshot_id snap_demo_B...; decision_time 2026-11-25T10:07:30Z",
      "closed candles: 1mx29, 2mx29, 3mx29, 5mx29, 15mx29, 1hx29, 4hx29"
     ],
     "observed_concurrent_calls_at_start": 4,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      }
     ]
    },
    "bull": {
     "name": "bull",
     "title": "Bull Researcher",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "fp_verified:1m",
       "candles:5m",
       "fp_verified:5m",
       "candles:15m",
       "fp_verified:15m",
       "candles:1h",
       "candles:4h",
       "price:last",
       "price:mark",
       "funding",
       "book"
      ],
      "incomplete": [
       "liquidations"
      ],
      "unverified": []
     },
     "latency_ms_simulated": 2140,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "side": "bull",
      "thesis": "Weak bull case: no analyst points bullish.",
      "conviction": "low",
      "evidence": [
       {
        "claim": "no analyst supports this side",
        "source": "analyst:trend"
       }
      ],
      "required_conditions": [
       "a verified orderflow shift in this direction"
      ],
      "invalidation_conditions": [
       "price closes below 58793.3"
      ],
      "opposing_evidence_challenged": [],
      "missing_or_unreliable_data": [
       "indicators are not in the snapshot",
       "liquidations are observed-only and incomplete"
      ],
      "data_quality": {
       "level": "good",
       "issues": []
      }
     },
     "facts": {
      "analyst votes": {
       "trend": "bearish",
       "structure": "bearish",
       "orderflow": "bearish",
       "momentum": "bearish"
      },
      "supporting analysts": [],
      "conviction (rule: >=3 votes high, 2 moderate, else low)": "low"
     },
     "input_sha256": "58184a1a6ec26978",
     "input_chars": 13142,
     "input_summary": [
      "13,116 chars of JSON; snapshot_id snap_demo_B...; decision_time 2026-11-25T10:07:30Z",
      "closed candles: 5mx24, 15mx24, 1hx24, 4hx12",
      "+ the four analyst reports (orderflow: only source-checked reliable_evidence)"
     ],
     "observed_concurrent_calls_at_start": 1,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      }
     ]
    },
    "bear": {
     "name": "bear",
     "title": "Bear Researcher",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "fp_verified:1m",
       "candles:5m",
       "fp_verified:5m",
       "candles:15m",
       "fp_verified:15m",
       "candles:1h",
       "candles:4h",
       "price:last",
       "price:mark",
       "funding",
       "book"
      ],
      "incomplete": [
       "liquidations"
      ],
      "unverified": []
     },
     "latency_ms_simulated": 2080,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "side": "bear",
      "thesis": "Defensive case: trend, structure, orderflow, momentum point bearish.",
      "conviction": "high",
      "evidence": [
       {
        "claim": "trend analyst reads bearish",
        "source": "analyst:trend"
       },
       {
        "claim": "structure analyst reads bearish",
        "source": "analyst:structure"
       },
       {
        "claim": "orderflow analyst reads bearish",
        "source": "analyst:orderflow"
       },
       {
        "claim": "momentum analyst reads bearish",
        "source": "analyst:momentum"
       }
      ],
      "required_conditions": [
       "orderflow stays bearish on verified footprint",
       "price holds the structure invalidation level"
      ],
      "invalidation_conditions": [
       "price closes above 58793.3"
      ],
      "opposing_evidence_challenged": [
       "bull case lacks orderflow and structure support"
      ],
      "missing_or_unreliable_data": [
       "indicators are not in the snapshot",
       "liquidations are observed-only and incomplete"
      ],
      "data_quality": {
       "level": "good",
       "issues": []
      }
     },
     "facts": {
      "analyst votes": {
       "trend": "bearish",
       "structure": "bearish",
       "orderflow": "bearish",
       "momentum": "bearish"
      },
      "supporting analysts": [
       "trend",
       "structure",
       "orderflow",
       "momentum"
      ],
      "conviction (rule: >=3 votes high, 2 moderate, else low)": "high"
     },
     "input_sha256": "58184a1a6ec26978",
     "input_chars": 13142,
     "input_summary": [
      "13,116 chars of JSON; snapshot_id snap_demo_B...; decision_time 2026-11-25T10:07:30Z",
      "closed candles: 5mx24, 15mx24, 1hx24, 4hx12",
      "+ the four analyst reports (orderflow: only source-checked reliable_evidence)"
     ],
     "observed_concurrent_calls_at_start": 2,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      }
     ]
    },
    "trader": {
     "name": "trader",
     "title": "Trader",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "fp_verified:1m",
       "candles:5m",
       "fp_verified:5m",
       "candles:15m",
       "fp_verified:15m",
       "candles:1h",
       "candles:4h",
       "price:last",
       "price:mark",
       "funding",
       "book"
      ],
      "incomplete": [
       "liquidations"
      ],
      "unverified": []
     },
     "latency_ms_simulated": 2460,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "decision": "SHORT",
      "entry_low": 58420.6,
      "entry_high": 58432.6,
      "stop_loss": 58793.3,
      "take_profits": [
       57861.5,
       57488.8
      ],
      "setup_expiry_minutes": 30,
      "rationale": "Proposal follows the stronger researcher; stop sits at the structure invalidation level.",
      "supporting_evidence": [
       {
        "claim": "structure analyst reads the same direction",
        "source": "analyst:structure"
       },
       {
        "claim": "researcher with the higher conviction backs the proposal",
        "source": "researcher:bear"
       }
      ],
      "contradicting_evidence": [],
      "bull_bear_disagreement": "bull low vs bear high; stronger side: bear",
      "missing_data_and_limitations": [
       "indicators are not in the snapshot",
       "single snapshot opinion only"
      ],
      "no_trade_reason": null
     },
     "facts": {
      "stronger side": "bear",
      "orderflow bias": "bearish",
      "overreach switch (mock behaviour, scenario C)": false,
      "last": 58420.6
     },
     "input_sha256": "b1bd5cadeab5c540",
     "input_chars": 14825,
     "input_summary": [
      "14,799 chars of JSON; snapshot_id snap_demo_B...; decision_time 2026-11-25T10:07:30Z",
      "closed candles: 5mx24, 15mx24, 1hx24, 4hx12",
      "+ the four analyst reports (orderflow: only source-checked reliable_evidence); + both theses and the code-built debate"
     ],
     "observed_concurrent_calls_at_start": 1,
     "withheld_audit_only": null,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      },
      {
       "rule": "direction gate: orderflow bias must match the proposal",
       "result": "passed",
       "detail": null
      },
      {
       "rule": "conflict gate: other analysts / opposing researcher must not contradict",
       "result": "passed",
       "detail": null
      }
     ]
    }
   },
   "debate": {
    "bull_conviction": "low",
    "bear_conviction": "high",
    "stronger_side": "bear",
    "disagreements": [
     "bull: Weak bull case: no analyst points bullish.",
     "bear: Defensive case: trend, structure, orderflow, momentum point bearish."
    ],
    "shared_limitations": [
     "indicators are not in the snapshot",
     "liquidations are observed-only and incomplete"
    ]
   },
   "data_quality": {
    "timeframes": [
     {
      "timeframe": "1m",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 29,
      "footprint_incomplete": 0,
      "footprint_unverified": 0,
      "footprint_id_gaps": 0,
      "footprint_missing_buckets": 0
     },
     {
      "timeframe": "2m",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 29,
      "footprint_incomplete": 0,
      "footprint_unverified": 0,
      "footprint_id_gaps": 0,
      "footprint_missing_buckets": 0
     },
     {
      "timeframe": "3m",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 29,
      "footprint_incomplete": 0,
      "footprint_unverified": 0,
      "footprint_id_gaps": 0,
      "footprint_missing_buckets": 0
     },
     {
      "timeframe": "5m",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 29,
      "footprint_incomplete": 0,
      "footprint_unverified": 0,
      "footprint_id_gaps": 0,
      "footprint_missing_buckets": 0
     },
     {
      "timeframe": "15m",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 29,
      "footprint_incomplete": 0,
      "footprint_unverified": 0,
      "footprint_id_gaps": 0,
      "footprint_missing_buckets": 0
     },
     {
      "timeframe": "1h",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 29,
      "footprint_incomplete": 0,
      "footprint_unverified": 0,
      "footprint_id_gaps": 0,
      "footprint_missing_buckets": 0
     },
     {
      "timeframe": "4h",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 29,
      "footprint_incomplete": 0,
      "footprint_unverified": 0,
      "footprint_id_gaps": 0,
      "footprint_missing_buckets": 0
     }
    ],
    "last_price_available": true,
    "order_book_available": true,
    "liquidations_available": true,
    "feed_ok": true,
    "snapshot_errors": [],
    "notes": [
     "funding is latest-only, no history",
     "observed-only: Binance pushes at most one liquidation snapshot per symbol per second, so this is not a complete record",
     "memory-only: the terminal loses all events on restart; when observation began is not exposed"
    ]
   },
   "limitations": [
    "funding is latest-only, no history",
    "observed-only: Binance pushes at most one liquidation snapshot per symbol per second, so this is not a complete record",
    "memory-only: the terminal loses all events on restart; when observation began is not exposed",
    "0 unverified and 0 incomplete footprint candles were withheld from or labelled in directional evidence",
    "outputs are opinions on one snapshot, not trade approvals"
   ],
   "preflight": [],
   "parallel": {
    "analysts_max_observed_concurrency": 4,
    "researchers_max_observed_concurrency": 2,
    "bull_bear_input_identical": true
   },
   "terminal_paths_hit_on_fake_transport": [
    "/api/footprint",
    "/api/health",
    "/api/klines",
    "/api/liquidations"
   ],
   "fake_terminal_requests": 16,
   "snapshot_errors": [],
   "trader_decision": "SHORT",
   "final": "SHORT",
   "system_prompts_head": {
    "trend": "ROLE:trend\nYou are one agent in a BTCUSDT Binance USDM Futur",
    "structure": "ROLE:structure\nYou are one agent in a BTCUSDT Binance USDM F",
    "orderflow": "ROLE:orderflow\nYou are one agent in a BTCUSDT Binance USDM F",
    "momentum": "ROLE:momentum\nYou are one agent in a BTCUSDT Binance USDM Fu",
    "bull": "ROLE:bull\nYou are one agent in a BTCUSDT Binance USDM Future",
    "bear": "ROLE:bear\nYou are one agent in a BTCUSDT Binance USDM Future",
    "trader": "ROLE:trader\nYou are one agent in a BTCUSDT Binance USDM Futu"
   },
   "overreach_mock": false
  },
  "C": {
   "key": "C",
   "title": "Insufficient evidence",
   "overview": {
    "last": 60105.2,
    "change_24h_pct": 0.1,
    "volume_24h_btc": 5508.8,
    "atr14_15m": 48.9,
    "rsi14_15m": 49.3,
    "timeframe": "15m (snapshot: 7 timeframes)",
    "spark": [
     60083.4,
     60106.6,
     60096.9,
     60069.7,
     60065.9,
     60092.2,
     60111.2,
     60096.1,
     60070.2,
     60072.5,
     60100.7,
     60114.6,
     60095.0,
     60071.6,
     60079.9,
     60108.8,
     60117.0,
     60093.7,
     60074.0,
     60087.9,
     60116.2,
     60118.4,
     60092.5,
     60077.5,
     60096.5,
     60122.7,
     60118.9,
     60091.7,
     60082.1,
     60105.2
    ],
    "ohlc15": [
     [
      60060.3,
      60098.9,
      60044.8,
      60083.4
     ],
     [
      60083.4,
      60126.0,
      60064.0,
      60106.6
     ],
     [
      60106.6,
      60118.2,
      60085.3,
      60096.9
     ],
     [
      60096.9,
      60112.4,
      60054.2,
      60069.7
     ],
     [
      60069.7,
      60089.1,
      60046.5,
      60065.9
     ],
     [
      60065.9,
      60103.8,
      60054.3,
      60092.2
     ],
     [
      60092.2,
      60126.7,
      60076.7,
      60111.2
     ],
     [
      60111.2,
      60130.6,
      60076.7,
      60096.1
     ],
     [
      60096.1,
      60107.7,
      60058.6,
      60070.2
     ],
     [
      60070.2,
      60088.0,
      60054.7,
      60072.5
     ],
     [
      60072.5,
      60120.1,
      60053.1,
      60100.7
     ],
     [
      60100.7,
      60126.2,
      60089.1,
      60114.6
     ],
     [
      60114.6,
      60130.1,
      60079.5,
      60095.0
     ],
     [
      60095.0,
      60114.4,
      60052.2,
      60071.6
     ],
     [
      60071.6,
      60091.5,
      60060.0,
      60079.9
     ],
     [
      60079.9,
      60124.3,
      60064.4,
      60108.8
     ],
     [
      60108.8,
      60136.4,
      60089.4,
      60117.0
     ],
     [
      60117.0,
      60128.6,
      60082.1,
      60093.7
     ],
     [
      60093.7,
      60109.2,
      60058.5,
      60074.0
     ],
     [
      60074.0,
      60107.3,
      60054.6,
      60087.9
     ],
     [
      60087.9,
      60127.8,
      60076.3,
      60116.2
     ],
     [
      60116.2,
      60133.9,
      60100.7,
      60118.4
     ],
     [
      60118.4,
      60137.8,
      60073.1,
      60092.5
     ],
     [
      60092.5,
      60104.1,
      60065.9,
      60077.5
     ],
     [
      60077.5,
      60112.0,
      60062.0,
      60096.5
     ],
     [
      60096.5,
      60142.1,
      60077.1,
      60122.7
     ],
     [
      60122.7,
      60134.3,
      60107.3,
      60118.9
     ],
     [
      60118.9,
      60134.4,
      60076.2,
      60091.7
     ],
     [
      60091.7,
      60111.1,
      60062.7,
      60082.1
     ],
     [
      60082.1,
      60116.8,
      60070.5,
      60105.2
     ]
    ]
   },
   "snapshot_id": "snap_demo_C",
   "decision_time": "2026-11-25T10:07:30+00:00",
   "status": "WAIT",
   "wait_reasons": [
    "trader proposed LONG but orderflow is insufficient_data (directional bias must be bullish): forced to WAIT, proposal withheld"
   ],
   "model_calls_counted_by_pipeline": 7,
   "agents": {
    "trend": {
     "name": "trend",
     "title": "Trend Analyst",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "candles:15m",
       "candles:1h",
       "candles:4h"
      ],
      "incomplete": [],
      "unverified": []
     },
     "latency_ms_simulated": 1420,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "direction": "neutral",
      "trend_strength": "weak",
      "timeframe_alignment": "aligned",
      "supporting_evidence": [
       {
        "claim": "4h closes moved 0.3% across the last 24 candles (neutral)",
        "source": "candles:4h"
       },
       {
        "claim": "1h closes are neutral across the last 24 candles",
        "source": "candles:1h"
       }
      ],
      "contradicting_evidence": [],
      "data_quality": {
       "level": "good",
       "issues": []
      },
      "reasoning_summary": "Higher timeframes read neutral: 4h neutral, 1h neutral, 15m neutral; alignment is aligned."
     },
     "facts": {
      "4h change over 24 candles (%)": 0.28,
      "1h bias": "neutral",
      "15m bias": "neutral",
      "last 4h close": 60003.6
     },
     "input_sha256": "7b3c487328cce864",
     "input_chars": 6121,
     "input_summary": [
      "6,095 chars of JSON; snapshot_id snap_demo_C...; decision_time 2026-11-25T10:07:30Z",
      "closed candles: 4hx29, 1hx29, 15mx29"
     ],
     "observed_concurrent_calls_at_start": 1,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      }
     ]
    },
    "structure": {
     "name": "structure",
     "title": "Structure Analyst",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "candles:1m",
       "candles:2m",
       "candles:3m",
       "candles:5m",
       "candles:15m"
      ],
      "incomplete": [],
      "unverified": []
     },
     "latency_ms_simulated": 1710,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "structure_bias": "neutral",
      "market_condition": "ranging",
      "events": [],
      "zones": [
       {
        "kind": "support",
        "timeframe": "15m",
        "low": 60054.6,
        "high": 60069.6
       },
       {
        "kind": "resistance",
        "timeframe": "15m",
        "low": 60127.1,
        "high": 60142.1
       }
      ],
      "invalidation_levels": [],
      "supporting_evidence": [
       {
        "claim": "15m range holds between the recent swing low and swing high",
        "source": "candles:15m"
       }
      ],
      "contradicting_evidence": [],
      "data_quality": {
       "level": "good",
       "issues": []
      },
      "reasoning_summary": "No confirmed break of structure: price is ranging between the 15m swing low and swing high."
     },
     "facts": {
      "15m swing high (last 12)": 60142.1,
      "15m swing low (last 12)": 60054.6,
      "bias": "neutral"
     },
     "input_sha256": "8512ddd38292f76b",
     "input_chars": 9801,
     "input_summary": [
      "9,775 chars of JSON; snapshot_id snap_demo_C...; decision_time 2026-11-25T10:07:30Z",
      "closed candles: 1mx29, 2mx29, 3mx29, 5mx29, 15mx29"
     ],
     "observed_concurrent_calls_at_start": 2,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      }
     ]
    },
    "orderflow": {
     "name": "orderflow",
     "title": "Orderflow Analyst",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "price:last",
       "price:mark",
       "funding"
      ],
      "incomplete": [
       "liquidations"
      ],
      "unverified": [
       "fp_unverified:1m",
       "fp_unverified:5m",
       "fp_unverified:15m"
      ]
     },
     "latency_ms_simulated": 1330,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "directional_bias": "insufficient_data",
      "reliable_evidence": [
       {
        "claim": "last price is available but carries no orderflow information",
        "source": "price:last"
       }
      ],
      "incomplete_evidence": [],
      "unverified_evidence": [
       {
        "claim": "5m footprint candles are unverified (session-wide trade id gaps), withheld from evidence",
        "source": "fp_unverified:5m"
       }
      ],
      "missing_data": [
       "historical L2 does not exist",
       "indicators (RSI, EMA, ADX, ATR) are not in the snapshot",
       "footprint cannot be verified: session-wide aggTrade id gaps are reported",
       "order book unavailable"
      ],
      "data_quality": {
       "level": "poor",
       "issues": [
        "no verified footprint",
        "no order book"
       ]
      },
      "reasoning_summary": "Footprint is unverified and the book is unavailable, so orderflow cannot support any direction."
     },
     "facts": {
      "verified 5m deltas": [],
      "book imbalance top10": null,
      "reliable ids": [
       "price:last",
       "price:mark",
       "funding"
      ],
      "unverified ids": [
       "fp_unverified:1m",
       "fp_unverified:5m",
       "fp_unverified:15m"
      ]
     },
     "input_sha256": "530dd3e0f2fd32a4",
     "input_chars": 2750,
     "input_summary": [
      "2,724 chars of JSON; snapshot_id snap_demo_C...; decision_time 2026-11-25T10:07:30Z",
      "footprint coverage: 1m v0/i0/u29, 5m v0/i0/u29, 15m v0/i0/u29"
     ],
     "observed_concurrent_calls_at_start": 3,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      }
     ]
    },
    "momentum": {
     "name": "momentum",
     "title": "Momentum Analyst",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "candles:1m",
       "candles:2m",
       "candles:3m",
       "candles:5m",
       "candles:15m",
       "candles:1h",
       "candles:4h",
       "price:last",
       "price:mark",
       "funding"
      ],
      "incomplete": [
       "liquidations"
      ],
      "unverified": []
     },
     "latency_ms_simulated": 1180,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "momentum": "neutral",
      "volatility_regime": "normal",
      "overextension": "none",
      "indicators_unavailable": [
       "RSI",
       "EMA",
       "ADX",
       "ATR"
      ],
      "supporting_evidence": [
       {
        "claim": "15m and 5m closes both read neutral",
        "source": "candles:15m"
       },
       {
        "claim": "last price is consistent with the 5m close sequence",
        "source": "price:last"
       }
      ],
      "contradicting_evidence": [],
      "data_quality": {
       "level": "good",
       "issues": []
      },
      "reasoning_summary": "Momentum is neutral on 15m and 5m; no overextension on 1h. Indicators are not in the snapshot."
     },
     "facts": {
      "15m change over 20 (%)": 0.02,
      "5m change over 20 (%)": 0.0,
      "1h change over 24 (%)": 0.02
     },
     "input_sha256": "d405289579e16479",
     "input_chars": 14584,
     "input_summary": [
      "14,558 chars of JSON; snapshot_id snap_demo_C...; decision_time 2026-11-25T10:07:30Z",
      "closed candles: 1mx29, 2mx29, 3mx29, 5mx29, 15mx29, 1hx29, 4hx29"
     ],
     "observed_concurrent_calls_at_start": 4,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      }
     ]
    },
    "bull": {
     "name": "bull",
     "title": "Bull Researcher",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "candles:5m",
       "candles:15m",
       "candles:1h",
       "candles:4h",
       "price:last",
       "price:mark",
       "funding"
      ],
      "incomplete": [
       "liquidations"
      ],
      "unverified": [
       "fp_unverified:1m",
       "fp_unverified:5m",
       "fp_unverified:15m"
      ]
     },
     "latency_ms_simulated": 2140,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "side": "bull",
      "thesis": "Weak bull case: no analyst points bullish.",
      "conviction": "low",
      "evidence": [
       {
        "claim": "no analyst supports this side",
        "source": "analyst:trend"
       }
      ],
      "required_conditions": [
       "a verified orderflow shift in this direction"
      ],
      "invalidation_conditions": [
       "a confirmed 15m structure break against the thesis"
      ],
      "opposing_evidence_challenged": [],
      "missing_or_unreliable_data": [
       "indicators are not in the snapshot",
       "liquidations are observed-only and incomplete"
      ],
      "data_quality": {
       "level": "good",
       "issues": []
      }
     },
     "facts": {
      "analyst votes": {
       "trend": "neutral",
       "structure": "neutral",
       "orderflow": "insufficient_data",
       "momentum": "neutral"
      },
      "supporting analysts": [],
      "conviction (rule: >=3 votes high, 2 moderate, else low)": "low"
     },
     "input_sha256": "d2cdceb2eb784b56",
     "input_chars": 10709,
     "input_summary": [
      "10,683 chars of JSON; snapshot_id snap_demo_C...; decision_time 2026-11-25T10:07:30Z",
      "closed candles: 5mx24, 15mx24, 1hx24, 4hx12",
      "+ the four analyst reports (orderflow: only source-checked reliable_evidence)"
     ],
     "observed_concurrent_calls_at_start": 1,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      }
     ]
    },
    "bear": {
     "name": "bear",
     "title": "Bear Researcher",
     "status": "ok",
     "error_code": null,
     "error_detail": null,
     "source_ids": {
      "reliable": [
       "candles:5m",
       "candles:15m",
       "candles:1h",
       "candles:4h",
       "price:last",
       "price:mark",
       "funding"
      ],
      "incomplete": [
       "liquidations"
      ],
      "unverified": [
       "fp_unverified:1m",
       "fp_unverified:5m",
       "fp_unverified:15m"
      ]
     },
     "latency_ms_simulated": 2080,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "side": "bear",
      "thesis": "Weak bear case: no analyst points bearish.",
      "conviction": "low",
      "evidence": [
       {
        "claim": "no analyst supports this side",
        "source": "analyst:trend"
       }
      ],
      "required_conditions": [
       "a verified orderflow shift in this direction"
      ],
      "invalidation_conditions": [
       "a confirmed 15m structure break against the thesis"
      ],
      "opposing_evidence_challenged": [],
      "missing_or_unreliable_data": [
       "indicators are not in the snapshot",
       "liquidations are observed-only and incomplete"
      ],
      "data_quality": {
       "level": "good",
       "issues": []
      }
     },
     "facts": {
      "analyst votes": {
       "trend": "neutral",
       "structure": "neutral",
       "orderflow": "insufficient_data",
       "momentum": "neutral"
      },
      "supporting analysts": [],
      "conviction (rule: >=3 votes high, 2 moderate, else low)": "low"
     },
     "input_sha256": "d2cdceb2eb784b56",
     "input_chars": 10709,
     "input_summary": [
      "10,683 chars of JSON; snapshot_id snap_demo_C...; decision_time 2026-11-25T10:07:30Z",
      "closed candles: 5mx24, 15mx24, 1hx24, 4hx12",
      "+ the four analyst reports (orderflow: only source-checked reliable_evidence)"
     ],
     "observed_concurrent_calls_at_start": 2,
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      }
     ]
    },
    "trader": {
     "name": "trader",
     "title": "Trader",
     "status": "failed",
     "error_code": "DIRECTIONAL_GATE",
     "error_detail": "proposal withheld by a code-side gate (see wait_reasons): orderflow bias or other analysts do not support its direction",
     "source_ids": {
      "reliable": [
       "candles:5m",
       "candles:15m",
       "candles:1h",
       "candles:4h",
       "price:last",
       "price:mark",
       "funding"
      ],
      "incomplete": [
       "liquidations"
      ],
      "unverified": [
       "fp_unverified:1m",
       "fp_unverified:5m",
       "fp_unverified:15m"
      ]
     },
     "latency_ms_simulated": 2460,
     "model_id": "mock-deterministic-v1 (NOT a real model)",
     "report": {
      "decision": "LONG",
      "entry_low": 60093.2,
      "entry_high": 60105.2,
      "stop_loss": 59943.2,
      "take_profits": [
       60348.2,
       60510.2
      ],
      "setup_expiry_minutes": 30,
      "rationale": "Proposal follows the stronger researcher; stop sits at the structure invalidation level.",
      "supporting_evidence": [
       {
        "claim": "structure analyst reads the same direction",
        "source": "analyst:structure"
       },
       {
        "claim": "researcher with the higher conviction backs the proposal",
        "source": "researcher:bull"
       }
      ],
      "contradicting_evidence": [
       {
        "claim": "orderflow bias is insufficient_data",
        "source": "analyst:orderflow"
       }
      ],
      "bull_bear_disagreement": "bull low vs bear low; stronger side: balanced",
      "missing_data_and_limitations": [
       "indicators are not in the snapshot",
       "single snapshot opinion only"
      ],
      "no_trade_reason": null
     },
     "facts": {
      "stronger side": "balanced",
      "orderflow bias": "insufficient_data",
      "overreach switch (mock behaviour, scenario C)": true,
      "last": 60105.2
     },
     "input_sha256": "51f722f1ff897fb3",
     "input_chars": 12078,
     "input_summary": [
      "12,052 chars of JSON; snapshot_id snap_demo_C...; decision_time 2026-11-25T10:07:30Z",
      "closed candles: 5mx24, 15mx24, 1hx24, 4hx12",
      "+ the four analyst reports (orderflow: only source-checked reliable_evidence); + both theses and the code-built debate"
     ],
     "observed_concurrent_calls_at_start": 1,
     "withheld_audit_only": {
      "decision": "LONG",
      "entry_low": 60093.2,
      "entry_high": 60105.2,
      "stop_loss": 59943.2,
      "take_profits": [
       60348.2,
       60510.2
      ],
      "setup_expiry_minutes": 30,
      "rationale": "Proposal follows the stronger researcher; stop sits at the structure invalidation level.",
      "supporting_evidence": [
       {
        "claim": "structure analyst reads the same direction",
        "source": "analyst:structure"
       },
       {
        "claim": "researcher with the higher conviction backs the proposal",
        "source": "researcher:bull"
       }
      ],
      "contradicting_evidence": [
       {
        "claim": "orderflow bias is insufficient_data",
        "source": "analyst:orderflow"
       }
      ],
      "bull_bear_disagreement": "bull low vs bear low; stronger side: balanced",
      "missing_data_and_limitations": [
       "indicators are not in the snapshot",
       "single snapshot opinion only"
      ],
      "no_trade_reason": null
     },
     "validation": [
      {
       "rule": "Pydantic schema (extra=forbid, frozen)",
       "result": "passed"
      },
      {
       "rule": "role_source_ids: only ids present in this agent's own packet may be cited",
       "result": "passed"
      },
      {
       "rule": "metric_claim guard (no RSI/EMA/ATR/CVD claims)",
       "result": "passed"
      },
      {
       "rule": "unsupported_number guard (typed evidence pools)",
       "result": "passed"
      },
      {
       "rule": "role-specific checks (structure candles / levels, thesis side, orderflow needs verified fp or book)",
       "result": "passed"
      },
      {
       "rule": "direction gate: orderflow bias must match the proposal",
       "result": "BLOCKED",
       "detail": "trader proposed LONG but orderflow is insufficient_data (directional bias must be bullish): forced to WAIT, proposal withheld"
      },
      {
       "rule": "conflict gate: other analysts / opposing researcher must not contradict",
       "result": "passed",
       "detail": null
      }
     ]
    }
   },
   "debate": {
    "bull_conviction": "low",
    "bear_conviction": "low",
    "stronger_side": "balanced",
    "disagreements": [
     "bull: Weak bull case: no analyst points bullish.",
     "bear: Weak bear case: no analyst points bearish."
    ],
    "shared_limitations": [
     "indicators are not in the snapshot",
     "liquidations are observed-only and incomplete"
    ]
   },
   "data_quality": {
    "timeframes": [
     {
      "timeframe": "1m",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 0,
      "footprint_incomplete": 0,
      "footprint_unverified": 29,
      "footprint_id_gaps": 3,
      "footprint_missing_buckets": 0
     },
     {
      "timeframe": "2m",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 0,
      "footprint_incomplete": 0,
      "footprint_unverified": 29,
      "footprint_id_gaps": 3,
      "footprint_missing_buckets": 0
     },
     {
      "timeframe": "3m",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 0,
      "footprint_incomplete": 0,
      "footprint_unverified": 29,
      "footprint_id_gaps": 3,
      "footprint_missing_buckets": 0
     },
     {
      "timeframe": "5m",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 0,
      "footprint_incomplete": 0,
      "footprint_unverified": 29,
      "footprint_id_gaps": 3,
      "footprint_missing_buckets": 0
     },
     {
      "timeframe": "15m",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 0,
      "footprint_incomplete": 0,
      "footprint_unverified": 29,
      "footprint_id_gaps": 3,
      "footprint_missing_buckets": 0
     },
     {
      "timeframe": "1h",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 0,
      "footprint_incomplete": 0,
      "footprint_unverified": 29,
      "footprint_id_gaps": 3,
      "footprint_missing_buckets": 0
     },
     {
      "timeframe": "4h",
      "candles_available": true,
      "candle_count": 29,
      "candles_complete": false,
      "candles_stale": false,
      "footprint_verified": 0,
      "footprint_incomplete": 0,
      "footprint_unverified": 29,
      "footprint_id_gaps": 3,
      "footprint_missing_buckets": 0
     }
    ],
    "last_price_available": true,
    "order_book_available": false,
    "liquidations_available": true,
    "feed_ok": true,
    "snapshot_errors": [],
    "notes": [
     "terminal reports 3 session-wide aggTrade id gap(s): footprint cannot be verified",
     "order book unavailable or stale: order book not synced in the terminal (live-only; no historical L2 exists)",
     "funding is latest-only, no history",
     "observed-only: Binance pushes at most one liquidation snapshot per symbol per second, so this is not a complete record",
     "memory-only: the terminal loses all events on restart; when observation began is not exposed"
    ]
   },
   "limitations": [
    "terminal reports 3 session-wide aggTrade id gap(s): footprint cannot be verified",
    "order book unavailable or stale: order book not synced in the terminal (live-only; no historical L2 exists)",
    "funding is latest-only, no history",
    "observed-only: Binance pushes at most one liquidation snapshot per symbol per second, so this is not a complete record",
    "memory-only: the terminal loses all events on restart; when observation began is not exposed",
    "203 unverified and 0 incomplete footprint candles were withheld from or labelled in directional evidence",
    "outputs are opinions on one snapshot, not trade approvals"
   ],
   "preflight": [],
   "parallel": {
    "analysts_max_observed_concurrency": 4,
    "researchers_max_observed_concurrency": 2,
    "bull_bear_input_identical": true
   },
   "terminal_paths_hit_on_fake_transport": [
    "/api/footprint",
    "/api/health",
    "/api/klines",
    "/api/liquidations"
   ],
   "fake_terminal_requests": 16,
   "snapshot_errors": [],
   "trader_decision": null,
   "final": "WAIT",
   "system_prompts_head": {
    "trend": "ROLE:trend\nYou are one agent in a BTCUSDT Binance USDM Futur",
    "structure": "ROLE:structure\nYou are one agent in a BTCUSDT Binance USDM F",
    "orderflow": "ROLE:orderflow\nYou are one agent in a BTCUSDT Binance USDM F",
    "momentum": "ROLE:momentum\nYou are one agent in a BTCUSDT Binance USDM Fu",
    "bull": "ROLE:bull\nYou are one agent in a BTCUSDT Binance USDM Future",
    "bear": "ROLE:bear\nYou are one agent in a BTCUSDT Binance USDM Future",
    "trader": "ROLE:trader\nYou are one agent in a BTCUSDT Binance USDM Futu"
   },
   "overreach_mock": true
  }
 },
 "counters": {
  "bedrock_calls": 0,
  "aws_calls": 0,
  "external_model_calls": 0,
  "live_market_requests": 0,
  "trading_requests": 0,
  "socket_attempts": 0
 },
 "accepted_stop_reasons": [
  "end_turn",
  "stop_sequence"
 ],
 "analysts": [
  "trend",
  "structure",
  "orderflow",
  "momentum"
 ],
 "safety_constants": {
  "execution_mode": "PAPER",
  "bedrock_enabled": false,
  "symbol": "BTCUSDT"
 }
};
