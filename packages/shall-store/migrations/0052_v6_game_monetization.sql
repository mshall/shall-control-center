-- 0052_v6_game_monetization — local-only monetization sandbox. No real money,
-- live ads, store submission or external payment provider; spend is virtual sparks.
CREATE TABLE IF NOT EXISTS game_monetization_policies (
  game_id TEXT PRIMARY KEY REFERENCES game_projects(id) ON DELETE CASCADE,
  sandbox_enabled INTEGER NOT NULL DEFAULT 0 CHECK (sandbox_enabled IN (0,1)),
  currency TEXT NOT NULL DEFAULT 'sparks',
  real_payments_enabled INTEGER NOT NULL DEFAULT 0 CHECK (real_payments_enabled = 0),
  ads_enabled INTEGER NOT NULL DEFAULT 0 CHECK (ads_enabled = 0),
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS game_sandbox_wallets (
  game_id TEXT PRIMARY KEY REFERENCES game_projects(id) ON DELETE CASCADE,
  balance_sparks INTEGER NOT NULL DEFAULT 0 CHECK (balance_sparks >= 0),
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS game_sandbox_ledger (
  id TEXT PRIMARY KEY,
  game_id TEXT NOT NULL REFERENCES game_projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('earn','spend')),
  sparks INTEGER NOT NULL CHECK (sparks > 0),
  product_id TEXT,
  note TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS game_sandbox_entitlements (
  game_id TEXT NOT NULL REFERENCES game_projects(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'sandbox_purchase',
  granted_at TEXT NOT NULL,
  PRIMARY KEY (game_id, product_id)
);
