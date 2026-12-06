"""AI service configuration. Env-only (prefix AI_); no .env file is read, no credential is stored here.

Safety constants are validated, not merely defaulted: AI_EXECUTION_MODE=LIVE, AI_SYMBOL=ETHUSDT, another AWS profile,
another region or another model ID fails at start-up. Nothing in this module touches AWS.
"""
from __future__ import annotations

from typing import Literal

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# SECURITY: the only AWS profile this project may use (SSO; ownership confirmed by the user). Anything else, including "default", is rejected
# so the SDK can never silently pick up another identity.
ALLOWED_AWS_PROFILES = frozenset({"refocusai"})


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="AI_", extra="ignore")

    port: int = 8100
    terminal_url: str = "http://localhost:8000"  # existing terminal backend; read-only GETs only. Never exposed over HTTP or stored in snapshots.
    terminal_timeout_seconds: float = Field(default=5.0, gt=0, le=30)
    terminal_max_retries: int = Field(default=1, ge=0, le=2)  # transient failures only (timeout / connect / 5xx / 429)
    terminal_cache_ttl_seconds: float = Field(default=2.0, ge=0, le=30)  # identical GETs inside this window reuse the response
    candle_limit: int = Field(default=200, ge=10, le=1500)  # closed candles requested per timeframe
    footprint_limit: int = Field(default=60, ge=1, le=500)
    liquidation_lookback_minutes: int = Field(default=60, ge=1, le=1440)
    snapshot_min_interval_seconds: float = Field(default=5.0, ge=0, le=300)  # manual-trigger rate limit; no background polling exists
    snapshot_store_size: int = Field(default=20, ge=1, le=200)
    # Phase 3 analysis workflow: manual trigger only, no scheduler. One run = exactly 7 model calls (4 analysts, bull, bear, trader).
    analysis_min_interval_seconds: float = Field(default=60.0, ge=0, le=3600)
    analysis_store_size: int = Field(default=10, ge=1, le=100)
    analysis_max_concurrency: int = Field(default=4, ge=1, le=4)  # parallel model calls inside one run
    # Single-value Literals: any other value is a validation error, so live execution cannot be switched on by config.
    execution_mode: Literal["PAPER"] = "PAPER"
    symbol: Literal["BTCUSDT"] = "BTCUSDT"

    # Bedrock is OFF by default. Pinned to the approved model / US inference profile / region: no substitution is possible via config.
    bedrock_enabled: bool = False
    provider: Literal["bedrock"] = "bedrock"
    aws_profile: str = "refocusai"
    aws_region: Literal["us-east-2"] = "us-east-2"
    bedrock_model_id: Literal["us.anthropic.claude-sonnet-5-5"] = "us.anthropic.claude-sonnet-5-5"
    # Cost guards: hard caps on what config may ask for.
    bedrock_max_tokens: int = Field(default=1024, ge=1, le=4096)
    bedrock_timeout_seconds: float = Field(default=30.0, gt=0, le=120)
    bedrock_max_retries: int = Field(default=1, ge=0, le=3)

    @field_validator("terminal_url")
    @classmethod
    def _terminal_url_is_plain_http(cls, v: str) -> str:
        if not v.startswith(("http://", "https://")):
            raise ValueError("terminal_url must be an http(s) URL")
        return v.rstrip("/")

    @field_validator("aws_profile")
    @classmethod
    def _profile_allowed(cls, v: str) -> str:
        if v not in ALLOWED_AWS_PROFILES:  # exact, case-sensitive match
            raise ValueError("aws_profile is not an approved AWS profile for this project")
        return v


settings = Settings()
