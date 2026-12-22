CREATE TABLE nexus_news (
    id text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),
    stock_id bigint NOT NULL REFERENCES stocks(id),
    sector text NOT NULL CHECK (length(sector) > 0),
    source text NOT NULL CHECK (length(source) > 0),
    source_kind text NOT NULL CHECK (source_kind IN ('rss', 'exchange', 'issuer', 'archive')),
    source_url text NOT NULL CHECK (source_url ~ '^https?://'),
    source_item_id text NOT NULL CHECK (length(source_item_id) > 0),
    headline text NOT NULL CHECK (length(headline) > 0),
    permitted_text text,
    published_at timestamptz NOT NULL,
    first_available_at timestamptz NOT NULL CHECK (first_available_at >= published_at),
    availability_basis text NOT NULL CHECK (availability_basis IN ('source_release', 'archived_version', 'captured')),
    event_category text NOT NULL,
    event_state text NOT NULL CHECK (event_state IN ('released', 'scheduled')),
    source_metadata jsonb NOT NULL CHECK (jsonb_typeof(source_metadata) = 'object'),
    imported_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX nexus_news_stock_available ON nexus_news (stock_id, first_available_at, published_at);
