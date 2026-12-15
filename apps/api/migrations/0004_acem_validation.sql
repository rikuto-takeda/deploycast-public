-- ACEM の検証に要るデータ（ADR 0010）と、見せない見積もり（ADR 0011）。
-- 本文・コード・ファイルパス・コミットメッセージは保存しない。

-- 規模の実績（ADR 0010 §1） ------------------------------------------------

-- ロックファイル・自動で作られたファイル・ベンダーのファイルを除いた、実質の行数。
-- PR が閉じたときにファイル一覧（GitHub API。最大3000ファイル）から数える
ALTER TABLE pull_requests ADD COLUMN effective_additions INTEGER;
ALTER TABLE pull_requests ADD COLUMN effective_deletions INTEGER;
ALTER TABLE pull_requests ADD COLUMN effective_files INTEGER;
-- 除く条件の版（packages/shared の規則一覧）。NULL ならまだ数えていない
ALTER TABLE pull_requests ADD COLUMN lines_rules_version TEXT;
-- ファイル一覧が上限（3000）で切れていたか
ALTER TABLE pull_requests ADD COLUMN files_truncated INTEGER;
-- レビューのコメント数（pull_request_review_comment）。本文は読まない
ALTER TABLE pull_requests ADD COLUMN review_comments INTEGER NOT NULL DEFAULT 0;

-- PR ごとの言語別の行数（実質）
CREATE TABLE pr_lang_lines (
  project_id TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  language TEXT NOT NULL,       -- 拡張子から判定した言語名。不明は other
  additions INTEGER NOT NULL,
  deletions INTEGER NOT NULL,
  files INTEGER NOT NULL,
  rules_version TEXT NOT NULL,
  PRIMARY KEY (project_id, pr_number, language)
);

-- リポジトリ全体の言語別の行数。CLI が PC の中で数えて送る（1日1回まで）
CREATE TABLE repo_snapshots (
  project_id TEXT,               -- 照合できるまで NULL（未登録リポジトリ）
  user_id TEXT NOT NULL,
  repo_hmac TEXT NOT NULL,
  taken_at TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  language TEXT NOT NULL,
  files INTEGER NOT NULL,
  lines INTEGER NOT NULL,
  rules_version TEXT NOT NULL,
  tool_name TEXT NOT NULL,
  tool_version TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (user_id, repo_hmac, head_sha, language)
);
CREATE INDEX repo_snapshots_project ON repo_snapshots(project_id, taken_at);

-- 人の作業（ADR 0010 §2） --------------------------------------------------

-- PR のレビュー依頼・準備完了・下書きへの戻しの時刻
CREATE TABLE pr_events (
  project_id TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  action TEXT NOT NULL,          -- review_requested / ready_for_review / converted_to_draft
  occurred_at TEXT NOT NULL,
  PRIMARY KEY (project_id, pr_number, action, occurred_at)
);

-- PR のコミット1件ごと。PR が閉じたときにコミット一覧（最大250件）とコミットごとの行数から取る
CREATE TABLE pr_commits (
  project_id TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  sha TEXT NOT NULL,
  authored_at TEXT,
  committed_at TEXT,
  author_github_id INTEGER,
  -- session：CLI が送ったセッションのコミット ／ coauthor：AI ツールの Co-Authored-By あり ／ human：どちらでもない
  origin TEXT NOT NULL,
  -- AI ツールの名前（coauthor のとき。claude / codex など）
  coauthor_tool TEXT,
  additions INTEGER,
  deletions INTEGER,
  files INTEGER,
  PRIMARY KEY (project_id, pr_number, sha)
);
CREATE INDEX pr_commits_sha ON pr_commits(project_id, sha);

-- 時給（任意入力）。変更の履歴を残す
CREATE TABLE hourly_rates (
  user_id TEXT NOT NULL REFERENCES users(id),
  rate_micro INTEGER NOT NULL,   -- 1時間あたり。通貨の100万分の1単位の整数
  currency TEXT NOT NULL,        -- USD / JPY
  effective_from TEXT NOT NULL,
  entered_at TEXT NOT NULL,
  PRIMARY KEY (user_id, entered_at)
);

-- CI の結果（ADR 0010 §3） -------------------------------------------------

-- チェックの実行1回ごと。チェック名はリポジトリごとのソルト付きハッシュだけを持つ
CREATE TABLE pr_checks (
  project_id TEXT NOT NULL,
  check_run_id INTEGER NOT NULL,
  pr_number INTEGER,             -- フォークからの PR などで分からないときは NULL
  name_hash TEXT NOT NULL,
  app_id INTEGER,
  head_sha TEXT NOT NULL,
  status TEXT NOT NULL,
  conclusion TEXT,
  started_at TEXT,
  completed_at TEXT,
  PRIMARY KEY (project_id, check_run_id)
);
CREATE INDEX pr_checks_pr ON pr_checks(project_id, pr_number);
CREATE INDEX pr_checks_sha ON pr_checks(project_id, head_sha);

-- 見せない見積もり（ADR 0011） ---------------------------------------------

-- 見積もりの版。登録時と、対象の文書が変わったときに作る
CREATE TABLE wbs_versions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  created_at TEXT NOT NULL,
  source_commit_sha TEXT,        -- 読んだ文書のコミット
  kind TEXT NOT NULL DEFAULT 'initial', -- initial（最初）/ update（変わった文書と前の版の一覧だけを渡した作り直し）
  docs_fingerprint TEXT,         -- 選んだ文書の組のハッシュ。同じなら作り直さない
  discover_rules_version TEXT,   -- 文書を選んだ規則の版（estimate/discover.ts）
  docs_count INTEGER NOT NULL,
  docs_bytes INTEGER NOT NULL,
  open_issues_count INTEGER NOT NULL,
  model_id TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  status TEXT NOT NULL,          -- ok / failed / skipped（文書がない、上限を超えた など）
  error_kind TEXT
);
CREATE INDEX wbs_versions_project ON wbs_versions(project_id, created_at);

-- 機能（WBS の1項目）。名前と説明は暗号化する
CREATE TABLE wbs_features (
  id TEXT PRIMARY KEY,
  wbs_version_id TEXT NOT NULL REFERENCES wbs_versions(id),
  project_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  name_enc TEXT NOT NULL,
  description_enc TEXT,
  domain TEXT,
  -- 見積もりの時点で、対応する Issue・PR がもう動いていたか（着手前の予測としての検証から外す）
  started_at_estimate INTEGER NOT NULL DEFAULT 0,
  -- FP の内訳（IFPUG の5要素の数）と、全体の複雑さ（low / average / high）
  fp_ei INTEGER, fp_eo INTEGER, fp_eq INTEGER, fp_ilf INTEGER, fp_eif INTEGER,
  fp_complexity TEXT,
  story_points REAL,
  -- ボトムアップの見積もり（γ が要らない）
  bottomup_minutes INTEGER,
  bottomup_tokens_in INTEGER,
  bottomup_tokens_out INTEGER,
  -- 完了と確定（§3）。完了は対応する Issue・PR がすべて閉じた時刻。最後に閉じてから30日動きがなければ確定
  completed_at TEXT,
  finalized_at TEXT
);
CREATE INDEX wbs_features_version ON wbs_features(wbs_version_id);
CREATE INDEX wbs_features_project ON wbs_features(project_id, finalized_at);

-- Issue・PR と機能の対応。feature_id が NULL なら「一覧にない作業」
CREATE TABLE task_feature_links (
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL,            -- issue / pr
  number INTEGER NOT NULL,
  wbs_version_id TEXT NOT NULL,
  feature_id TEXT,
  confidence REAL,
  model_id TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  linked_at TEXT NOT NULL,
  PRIMARY KEY (project_id, kind, number, wbs_version_id)
);
CREATE INDEX task_feature_links_feature ON task_feature_links(feature_id);

-- γ（1 FP・1 SP あたりのトークン量）の版
CREATE TABLE gamma_versions (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,            -- simple（全トークン）/ acem（1回目の作業のトークン）
  unit TEXT NOT NULL,            -- fp / sp
  group_key TEXT NOT NULL,       -- all、または model:… / lang:… / type:…
  sample_size INTEGER NOT NULL,
  gamma_in REAL NOT NULL,
  gamma_out REAL NOT NULL,
  cutoff_at TEXT NOT NULL,       -- この時刻までに確定した機能だけから計算した
  method_version TEXT NOT NULL,
  computed_at TEXT NOT NULL
);
CREATE INDEX gamma_versions_lookup ON gamma_versions(kind, unit, group_key, cutoff_at);

-- 機能ごとの見積もり。着手前に出したものだけを検証に使う
CREATE TABLE feature_estimates (
  feature_id TEXT NOT NULL REFERENCES wbs_features(id),
  method TEXT NOT NULL,          -- fp_simple / fp_acem / sp / bottomup
  gamma_version_id TEXT,         -- bottomup は NULL
  est_tokens_in INTEGER,
  est_tokens_out INTEGER,
  est_cost_micro INTEGER,        -- 見積もった時点の単価で換算（単価の版は estimated_at の日付）
  pricing_model_id TEXT,         -- 換算に使ったモデル
  rf REAL,                       -- fp_acem のとき
  cf REAL,
  before_start INTEGER NOT NULL, -- 見積もった時点で機能が未着手だったか
  estimated_at TEXT NOT NULL,
  PRIMARY KEY (feature_id, method, estimated_at)
);

-- 見積もりと対応づけに使った AI の利用料（アトイクラの負担）。キャッシュの効き具合も残す（ADR 0011 §4.1）
CREATE TABLE llm_usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT,
  purpose TEXT NOT NULL,         -- wbs / link
  model_id TEXT NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  cache_read_tokens INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cost_micro INTEGER NOT NULL,
  batch INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX llm_usage_project_time ON llm_usage(project_id, created_at);
