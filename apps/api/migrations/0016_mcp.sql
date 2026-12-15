-- MCP サーバー（要件定義書 §4.5。フェーズ4）。読み取り用のキーと、エージェントの自己申告

-- 読み取り用のキーは、同じ PC の送信用キーと組にする（PC の接続を解除すると両方無効になる）
ALTER TABLE api_keys ADD COLUMN paired_with TEXT;

-- エージェントの自己申告（着手の宣言と自己見積もり、完了と分類）。文章（notes など）は保存しない
CREATE TABLE agent_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id),
  api_key_id TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  feature_id TEXT NOT NULL REFERENCES wbs_features(id),
  kind TEXT NOT NULL CHECK (kind IN ('declare', 'complete')),
  -- 着手の宣言のときの自己見積もり
  self_minutes INTEGER,
  self_tokens INTEGER,
  -- 完了のときの分類の自己申告（要件定義書 §4.1.4 の2番目）
  task_type TEXT,
  domain TEXT,
  -- 申告した時点で、その機能に作業の記録がもうあったか（着手前の見積もりかを区別する）
  had_activity INTEGER NOT NULL,
  model_id TEXT,
  reported_at TEXT NOT NULL
);
CREATE INDEX agent_reports_feature ON agent_reports(feature_id, kind, reported_at);
