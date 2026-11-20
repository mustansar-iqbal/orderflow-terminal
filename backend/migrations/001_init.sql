-- TimescaleDB is optional: hypertable creation is skipped when the extension is absent.
CREATE TABLE IF NOT EXISTS agg_trades (
    symbol         TEXT             NOT NULL,
    agg_id         BIGINT           NOT NULL,
    ts             TIMESTAMPTZ      NOT NULL,
    price          DOUBLE PRECISION NOT NULL,
    qty            DOUBLE PRECISION NOT NULL,
    buyer_is_maker BOOLEAN          NOT NULL,   -- true => aggressive SELL
    PRIMARY KEY (symbol, agg_id, ts)
);
CREATE INDEX IF NOT EXISTS agg_trades_symbol_ts ON agg_trades (symbol, ts DESC);

CREATE TABLE IF NOT EXISTS liquidations (
    symbol TEXT NOT NULL, ts TIMESTAMPTZ NOT NULL, side TEXT NOT NULL,
    price DOUBLE PRECISION NOT NULL, qty DOUBLE PRECISION NOT NULL
);
CREATE INDEX IF NOT EXISTS liquidations_ts ON liquidations (ts DESC);

DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'timescaledb') THEN
        PERFORM create_hypertable('agg_trades', 'ts', if_not_exists => TRUE, migrate_data => TRUE);
        PERFORM create_hypertable('liquidations', 'ts', if_not_exists => TRUE, migrate_data => TRUE);
    END IF;
END $$;
