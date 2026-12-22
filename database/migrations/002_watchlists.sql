CREATE TABLE paper_accounts (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_key text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE watchlists (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id bigint NOT NULL REFERENCES paper_accounts(id) ON DELETE CASCADE,
    name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 60),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (account_id, name)
);

CREATE TABLE watchlist_items (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    watchlist_id bigint NOT NULL REFERENCES watchlists(id) ON DELETE CASCADE,
    stock_id bigint NOT NULL REFERENCES stocks(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (watchlist_id, stock_id)
);

CREATE INDEX watchlist_items_stock ON watchlist_items (stock_id);
