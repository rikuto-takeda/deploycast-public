-- 閲覧専用の共有リンク（要件定義書 §4.4。フェーズ3）。プロジェクトごとに発行・失効できる
-- token_hash で探し、token_enc（暗号化）は発行した人がもう一度リンクを見るためだけに使う
CREATE TABLE share_links (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  created_by TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  token_enc TEXT NOT NULL,
  -- 1 なら金額を隠す（進み具合だけを見せる）
  hide_cost INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  last_viewed_at TEXT
);
CREATE INDEX share_links_project ON share_links(project_id, revoked_at);
