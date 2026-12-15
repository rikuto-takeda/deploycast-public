-- フェーズ1：収集のためのスキーマ（要件定義書 §5.2）
-- 日時はすべて UTC の ISO 8601 文字列。金額はマイクロドルの整数。
-- Issue・PR のタイトルと本文は保存しない（ADR 0001）。保存するのは特徴量だけ。

-- ユーザーとログイン ------------------------------------------------------

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  github_user_id INTEGER NOT NULL UNIQUE,
  github_login TEXT NOT NULL,
  -- リポジトリ照合用の鍵（ADR 0006）。ENCRYPTION_KEY で暗号化
  repo_key_enc TEXT NOT NULL,
  -- GitHub のユーザートークン（リポジトリへのアクセス確認用）。暗号化
  gh_refresh_token_enc TEXT,
  gh_refresh_expires_at TEXT,
  access_synced_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE web_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX web_sessions_user ON web_sessions(user_id);

-- CLI の接続（ブラウザ承認）。キー本体はここに保存しない。承認後、CLI が受け取る時に1度だけ発行する
CREATE TABLE device_codes (
  device_code_hash TEXT PRIMARY KEY,
  user_code TEXT NOT NULL UNIQUE,
  device_name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'denied', 'consumed')),
  user_id TEXT REFERENCES users(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  approved_at TEXT
);

-- 送信専用キー（ADR 0006）。保存するのはハッシュだけ
CREATE TABLE api_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  device_name TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scope TEXT NOT NULL CHECK (scope IN ('ingest', 'read')),
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);
CREATE INDEX api_keys_user ON api_keys(user_id);

-- GitHub ------------------------------------------------------------------

CREATE TABLE installations (
  id INTEGER PRIMARY KEY, -- GitHub の installation id
  account_login TEXT NOT NULL,
  account_type TEXT NOT NULL,
  created_at TEXT NOT NULL,
  suspended_at TEXT,
  deleted_at TEXT
);

CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  github_repo_id INTEGER NOT NULL UNIQUE,
  installation_id INTEGER NOT NULL REFERENCES installations(id),
  -- 現在の名前（github.com/owner/repo の owner/repo 部分、小文字）
  full_name TEXT NOT NULL,
  is_private INTEGER NOT NULL,
  -- ファイルパスのハッシュに使う、リポジトリごとのソルト（§5.4）
  path_salt TEXT NOT NULL,
  settings TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  removed_at TEXT
);
CREATE INDEX projects_installation ON projects(installation_id);

-- 名前変更・移管の履歴
CREATE TABLE repo_aliases (
  project_id TEXT NOT NULL REFERENCES projects(id),
  full_name TEXT NOT NULL,
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  PRIMARY KEY (project_id, full_name, valid_from)
);

-- ユーザーが GitHub 上でアクセスできるリポジトリと、そのユーザーの鍵で計算した HMAC（§4.1.6）
-- 名前変更後も古い remote のままの PC があるため、旧名の HMAC も残す（1プロジェクトに複数行）
CREATE TABLE user_repo_access (
  user_id TEXT NOT NULL REFERENCES users(id),
  repo_hmac TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects(id),
  checked_at TEXT NOT NULL,
  PRIMARY KEY (user_id, repo_hmac)
);
CREATE INDEX user_repo_access_project ON user_repo_access(project_id);

CREATE TABLE milestones (
  project_id TEXT NOT NULL REFERENCES projects(id),
  number INTEGER NOT NULL,
  state TEXT NOT NULL,
  due_on TEXT,
  created_at TEXT NOT NULL,
  closed_at TEXT,
  PRIMARY KEY (project_id, number)
);

CREATE TABLE issues (
  project_id TEXT NOT NULL REFERENCES projects(id),
  number INTEGER NOT NULL,
  github_issue_id INTEGER NOT NULL,
  state TEXT NOT NULL,          -- open / closed
  state_reason TEXT,            -- completed / not_planned / duplicate / reopened
  labels TEXT NOT NULL DEFAULT '[]',
  milestone_number INTEGER,
  author_github_id INTEGER,
  task_type TEXT,
  size TEXT,
  domain TEXT,
  taxonomy_version TEXT,
  -- 着手前スナップショット（§5.3）。一度書いたら上書きしない
  snapshot_features TEXT,
  snapshot_taken_at TEXT,
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, number)
);
CREATE INDEX issues_state ON issues(project_id, state);

CREATE TABLE pull_requests (
  project_id TEXT NOT NULL REFERENCES projects(id),
  number INTEGER NOT NULL,
  github_pr_id INTEGER NOT NULL,
  state TEXT NOT NULL,
  head_ref TEXT,
  author_github_id INTEGER,
  -- 本文の `Closes #123` から取った閉じる対象（JSON配列）。本文は保存しない
  closes_issues TEXT NOT NULL DEFAULT '[]',
  mentions_issues TEXT NOT NULL DEFAULT '[]',
  labels TEXT NOT NULL DEFAULT '[]',
  task_type TEXT,
  size TEXT,
  domain TEXT,
  taxonomy_version TEXT,
  opened_at TEXT NOT NULL,
  merged_at TEXT,
  closed_at TEXT,
  merge_commit_sha TEXT,
  review_rounds INTEGER NOT NULL DEFAULT 0,
  additions INTEGER,
  deletions INTEGER,
  changed_files INTEGER,
  reverted_at TEXT,
  followup_fix_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, number)
);
CREATE INDEX pull_requests_head ON pull_requests(project_id, head_ref);
CREATE INDEX pull_requests_merge_sha ON pull_requests(project_id, merge_commit_sha);
CREATE INDEX pull_requests_merged ON pull_requests(project_id, merged_at);

-- マージ後の手戻り検出用。パスはリポジトリごとのソルト付きハッシュだけを持つ
CREATE TABLE pr_files (
  project_id TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  path_hash TEXT NOT NULL,
  PRIMARY KEY (project_id, pr_number, path_hash)
);
CREATE INDEX pr_files_hash ON pr_files(project_id, path_hash);

-- push されたコミットと、メッセージから取った Issue 参照。メッセージ本文は保存しない
CREATE TABLE commit_refs (
  project_id TEXT NOT NULL,
  sha TEXT NOT NULL,
  closes_issues TEXT NOT NULL DEFAULT '[]',
  mentions_issues TEXT NOT NULL DEFAULT '[]',
  reverts_sha TEXT,
  pushed_at TEXT NOT NULL,
  PRIMARY KEY (project_id, sha)
);

-- セッション --------------------------------------------------------------

CREATE TABLE sessions (
  id TEXT PRIMARY KEY, -- ツールのセッションID
  user_id TEXT NOT NULL REFERENCES users(id),
  api_key_id TEXT NOT NULL,
  project_id TEXT REFERENCES projects(id), -- 照合できるまで NULL（未登録リポジトリ）
  repo_hmac TEXT,
  tool_name TEXT NOT NULL,
  tool_version TEXT NOT NULL,
  model_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  end_reason TEXT,
  start_source TEXT,
  branch TEXT,
  head_commit TEXT,
  files_changed INTEGER NOT NULL,
  lines_added INTEGER NOT NULL,
  lines_deleted INTEGER NOT NULL,
  tool_calls INTEGER NOT NULL,
  tool_errors INTEGER NOT NULL,
  user_turns INTEGER NOT NULL,
  usage_status TEXT NOT NULL CHECK (usage_status IN ('ok', 'partial', 'parse_failed')),
  -- parse_failed のときトークン数・コストは NULL（0 にしない）
  tokens_in INTEGER,
  tokens_out INTEGER,
  tokens_cache_read INTEGER,
  tokens_cache_write_5m INTEGER,
  tokens_cache_write_1h INTEGER,
  tokens_thinking INTEGER,
  -- 単価が分からないモデルを含む場合も NULL
  cost_microusd_equiv INTEGER,
  active_seconds INTEGER NOT NULL,
  idle_threshold_seconds INTEGER NOT NULL,
  failure_count INTEGER NOT NULL,
  recorded_at TEXT NOT NULL,
  received_at TEXT NOT NULL
);
CREATE INDEX sessions_project_time ON sessions(project_id, started_at);
CREATE INDEX sessions_user_hmac ON sessions(user_id, repo_hmac);

-- モデルごとの使用量とコスト。単価を直したら、ここから再計算する
CREATE TABLE session_usage (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  model_id TEXT NOT NULL,
  speed TEXT NOT NULL,
  inference_geo TEXT NOT NULL DEFAULT '',
  tokens_in INTEGER NOT NULL,
  tokens_out INTEGER NOT NULL,
  tokens_cache_read INTEGER NOT NULL,
  tokens_cache_write_5m INTEGER NOT NULL,
  tokens_cache_write_1h INTEGER NOT NULL,
  tokens_thinking INTEGER,
  requests INTEGER NOT NULL,
  cost_microusd INTEGER, -- 単価が見つからなければ NULL
  PRIMARY KEY (session_id, model_id, speed, inference_geo)
);

CREATE TABLE session_turns (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  turn_index INTEGER NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  PRIMARY KEY (session_id, turn_index)
);

CREATE TABLE session_commits (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  sha TEXT NOT NULL,
  PRIMARY KEY (session_id, sha)
);
CREATE INDEX session_commits_sha ON session_commits(sha);

CREATE TABLE model_switches (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  idx INTEGER NOT NULL,
  from_model TEXT NOT NULL,
  to_model TEXT NOT NULL,
  switched_at TEXT NOT NULL,
  PRIMARY KEY (session_id, idx)
);

CREATE TABLE session_failures (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  idx INTEGER NOT NULL,
  kind TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (session_id, idx)
);

-- セッションとタスクの紐付け（§4.1.3）。1セッション1件
CREATE TABLE session_links (
  session_id TEXT PRIMARY KEY REFERENCES sessions(id),
  project_id TEXT NOT NULL,
  issue_number INTEGER,
  pr_number INTEGER,
  method TEXT NOT NULL CHECK (method IN ('explicit', 'branch', 'commit', 'inferred', 'manual')),
  confidence TEXT NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
  linked_at TEXT NOT NULL
);
CREATE INDEX session_links_issue ON session_links(project_id, issue_number);
CREATE INDEX session_links_pr ON session_links(project_id, pr_number);
