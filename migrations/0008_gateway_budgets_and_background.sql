CREATE INDEX IF NOT EXISTS usage_client_ts ON usage (client, ts);

CREATE TABLE IF NOT EXISTS openai_background (
  id TEXT PRIMARY KEY,
  ts TEXT NOT NULL,
  client TEXT NOT NULL,
  app TEXT,
  model TEXT,
  organization_id TEXT,
  request_id TEXT,
  stream INTEGER NOT NULL,
  completion_window TEXT,
  next_check_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'settled', 'unavailable'))
);
CREATE INDEX IF NOT EXISTS openai_background_due ON openai_background (state, next_check_at);
