from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    log_level: str = "INFO"
    cors_origins: str = "http://localhost:5173,http://localhost:8080"
    fapi_url: str = "https://fapi.binance.com"
    # Binance split its futures WS: depth on /public, trades/kline/markPrice/forceOrder on /market.
    ws_public_url: str = "wss://fstream.binance.com/public/stream"
    ws_market_url: str = "wss://fstream.binance.com/market/stream"
    default_symbols: str = "BTCUSDT,ETHUSDT,SOLUSDT"
    # Most recent N aggTrades loaded via REST to seed the footprint (contiguous up to the live stream).
    footprint_backfill_trades: int = 20000
    book_depth_levels: int = 200  # levels per side sent to the UI (sorting/filtering needs depth, not just top-of-book)
    client_queue_size: int = 500
    batch_interval_ms: int = 100
    stale_after_seconds: float = 5.0
    large_trade_usd: float = 250_000
    sr_large_trade_usd: float = 100_000  # aggTrade notional counted as 'large' by the S/R confluence engine
    sr_liq_ref_usd: float = 500_000  # observed liquidation notional in a zone that maps to a full liquidation score
    sr_history_interval: str = "1h"  # closed candles used for historical S/R (500 candles lookback)
    database_url: str = ""  # empty -> persistence disabled
    redis_url: str = ""
    max_symbols_per_client: int = 3


settings = Settings()
