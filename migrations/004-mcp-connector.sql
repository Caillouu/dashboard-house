CREATE TABLE IF NOT EXISTS quest_references (
  reference TEXT PRIMARY KEY,
  quest_id TEXT NOT NULL,
  title TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_credentials (
  hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('code', 'access', 'refresh')),
  family TEXT NOT NULL,
  resource TEXT NOT NULL,
  redirect_uri TEXT,
  challenge TEXT,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE INDEX IF NOT EXISTS oauth_credentials_family ON oauth_credentials(family);
