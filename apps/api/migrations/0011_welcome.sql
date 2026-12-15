-- 登録時のページ（ADR 0016）：アンケートと利用規約への同意。

-- アンケート：立場・AI コーディングツールの使用歴・言語とフレームワークへの慣れ。
-- 答え直しの履歴を残すため、上書きせず1行ずつ足す。skipped は常に 0（必須にする前の名残。答えずに進むことはできない）
CREATE TABLE user_surveys (
  user_id TEXT NOT NULL REFERENCES users(id),
  survey_version TEXT NOT NULL,
  role TEXT,                   -- student / junior / mid / senior
  ai_tool_experience TEXT,     -- lt_6m / 6m_1y / gt_1y
  stack_familiarity TEXT,      -- new / experienced / expert
  skipped INTEGER NOT NULL,
  answered_at TEXT NOT NULL,
  PRIMARY KEY (user_id, answered_at)
);

-- 利用規約への同意。同意を求めるのは最初の1回だけ。どの版に同意したかを残す
CREATE TABLE terms_acceptances (
  user_id TEXT NOT NULL REFERENCES users(id),
  terms_version TEXT NOT NULL,
  accepted_at TEXT NOT NULL,
  PRIMARY KEY (user_id, terms_version)
);
