-- 要件定義書の差分の確認の記録（2026-11-18）。push のあとの確認で WBS を更新しなかったときも、理由を1行残す。
-- 文書のパスは残さず、数だけ（変更されたファイル・文書の変更・新しい文書の候補と採用）
CREATE TABLE wbs_update_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  head_sha TEXT,
  -- disabled / over_budget / no_wbs / same_commit / no_repo / no_doc_changes / updated / failed
  outcome TEXT NOT NULL,
  files_changed INTEGER,
  doc_changes INTEGER,
  new_doc_candidates INTEGER,
  new_docs INTEGER,
  wbs_version_id TEXT
);
CREATE INDEX wbs_update_checks_project ON wbs_update_checks(project_id, checked_at);
