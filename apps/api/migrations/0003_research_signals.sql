-- 見積もりモデル（ACEM など）を検証できるようにするための記録（ADR 0007）。
-- どれも後から取り戻せないため、表示に使わなくても今から記録する（要件定義書 §5.4）。

-- ターンごとの自律度・却下の信号・使用量（送信データの schemaVersion 2）。
-- 古い CLI からのセッションは NULL（「0回」と「記録していない」を区別する）
ALTER TABLE session_turns ADD COLUMN permission_mode TEXT;
ALTER TABLE session_turns ADD COLUMN interrupted INTEGER;
ALTER TABLE session_turns ADD COLUMN tool_calls INTEGER;
ALTER TABLE session_turns ADD COLUMN tool_errors INTEGER;
ALTER TABLE session_turns ADD COLUMN tools_not_completed INTEGER;
ALTER TABLE session_turns ADD COLUMN permission_asks INTEGER;
ALTER TABLE session_turns ADD COLUMN auto_denials INTEGER;
ALTER TABLE session_turns ADD COLUMN tokens_in INTEGER;
ALTER TABLE session_turns ADD COLUMN tokens_out INTEGER;
ALTER TABLE session_turns ADD COLUMN tokens_cache_read INTEGER;
ALTER TABLE session_turns ADD COLUMN tokens_cache_write INTEGER;
ALTER TABLE session_turns ADD COLUMN requests INTEGER;
ALTER TABLE session_turns ADD COLUMN max_context_tokens INTEGER;
ALTER TABLE session_turns ADD COLUMN subagent_requests INTEGER;
ALTER TABLE session_turns ADD COLUMN subagent_tokens INTEGER;

-- PR のレビュー1件ごとの状態と時刻（本文は保存しない）。pull_requests.review_rounds は修正依頼の回数として残す
CREATE TABLE pr_reviews (
  project_id TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  review_id INTEGER NOT NULL,
  state TEXT NOT NULL,          -- approved / changes_requested / commented / dismissed
  reviewer_github_id INTEGER,
  submitted_at TEXT NOT NULL,
  PRIMARY KEY (project_id, review_id)
);
CREATE INDEX pr_reviews_pr ON pr_reviews(project_id, pr_number);

-- 着手前にわかる規模。ラベルから取り、最初のセッションが紐付いた後は変えない。
-- issues.size は従来どおり PR の差分量から決まる「終わってからわかる規模」
ALTER TABLE issues ADD COLUMN planned_size TEXT;
ALTER TABLE issues ADD COLUMN story_points REAL;

-- 毎日の予測の記録。後から予測の当たり外れ（MMRE / PRED(25)）を測るため
CREATE TABLE forecasts (
  project_id TEXT NOT NULL,
  as_of TEXT NOT NULL,          -- 日付（UTC、YYYY-MM-DD）
  method_version TEXT NOT NULL, -- 予測方法の版。方法を変えたら上げる
  spent_micro INTEGER NOT NULL,
  remaining_micro INTEGER,      -- 出せなかったときは NULL
  remaining_basis TEXT,         -- size / overall
  days_left REAL,
  open_tasks INTEGER NOT NULL,
  done_tasks INTEGER NOT NULL,
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (project_id, as_of, method_version)
);
