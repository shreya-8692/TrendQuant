WITH account AS (
    INSERT INTO paper_accounts (account_key) VALUES ('development')
    ON CONFLICT (account_key) DO UPDATE SET account_key = EXCLUDED.account_key
    RETURNING id
)
INSERT INTO watchlists (account_id, name)
SELECT id, 'Default' FROM account
ON CONFLICT (account_id, name) DO NOTHING;
