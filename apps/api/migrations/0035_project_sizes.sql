-- 終了したプロジェクトの規模（ADR 0029）。全機能が完了し、30日作業がなかったら、GitHub から最終の成果物の規模を測る。
-- 言語ごとの「1 FP あたりの行数」（FP の係数）を、研究で求めるため。ソースコードの中身は読まない

-- CLI が数えるリポジトリ全体の行数のうち、テストのコード（行数の規則 2026-10-14.1 から。それより前は NULL）
ALTER TABLE repo_snapshots ADD COLUMN test_files INTEGER;
ALTER TABLE repo_snapshots ADD COLUMN test_lines INTEGER;

CREATE TABLE project_sizes (
  project_id TEXT PRIMARY KEY,
  -- 全機能が完了した日時（最後に完了した機能の日時）。完了でなくなったら（確定前なら）行を消す
  completed_at TEXT NOT NULL,
  -- 最後に作業した日（日本時間。プロンプトかコミット）
  last_work_on TEXT,
  -- 確定した日時（全機能完了と最後の作業から30日たった）。確定したら変えない
  finalized_at TEXT,
  wbs_version_id TEXT,
  features INTEGER NOT NULL,
  -- FP（未調整）の合計と、FP がなかった機能の数
  fp REAL,
  fp_missing INTEGER NOT NULL DEFAULT 0,
  primary_language TEXT,
  -- GitHub から測った結果。pending → running → done（失敗したら failed）
  measure_status TEXT,
  head_sha TEXT,
  branch TEXT,
  commits_total INTEGER,
  commits_measured INTEGER NOT NULL DEFAULT 0,
  -- 飛ばしたマージコミットの数。履歴が上限より長くて途中までしか測っていない
  merges_skipped INTEGER NOT NULL DEFAULT 0,
  history_truncated INTEGER NOT NULL DEFAULT 0,
  -- ファイル一覧（Git Trees）が GitHub の上限で切れていた
  tree_truncated INTEGER NOT NULL DEFAULT 0,
  lines_rules_version TEXT,
  measured_at TEXT,
  recorded_at TEXT NOT NULL
);

-- 言語ごとの規模。行数はコミットごとの追加・削除行数の合計（足し上げ）、バイト数は最後のコミットのファイル一覧から
CREATE TABLE project_size_languages (
  project_id TEXT NOT NULL,
  language TEXT NOT NULL,
  lines_added INTEGER NOT NULL DEFAULT 0,
  lines_deleted INTEGER NOT NULL DEFAULT 0,
  test_lines_added INTEGER NOT NULL DEFAULT 0,
  test_lines_deleted INTEGER NOT NULL DEFAULT 0,
  files INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  test_files INTEGER NOT NULL DEFAULT 0,
  test_bytes INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, language)
);

-- 測るコミットの一覧（既定のブランチの、マージコミットを除いたもの）。少しずつ測るので、測ったかを残す
CREATE TABLE project_size_commits (
  project_id TEXT NOT NULL,
  sha TEXT NOT NULL,
  measured INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (project_id, sha)
);
