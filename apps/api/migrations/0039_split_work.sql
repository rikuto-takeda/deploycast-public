-- 1つのコミットを複数の機能に分ける（ADR 0030 §2）。変更したファイルごとに機能を判定し、機能ごとの実質の行数を残す。
-- feature_id が NULL の行は、どの機能にも当てはまらないファイル（共通の土台・設定・文書など）。ファイルのパスは保存しない
CREATE TABLE commit_feature_lines (
  project_id TEXT NOT NULL,
  sha TEXT NOT NULL,
  feature_id TEXT,
  lines INTEGER NOT NULL,
  files INTEGER NOT NULL
);
CREATE INDEX commit_feature_lines_sha ON commit_feature_lines (project_id, sha);

-- ファイルごとの判定の版。NULL ならコミット全体で1つの機能だけを選んだ古い対応づけ（毎日の記録のときに少しずつやり直す）
ALTER TABLE commit_feature_links ADD COLUMN split_version TEXT;

-- セッションのコミットの出どころ（ADR 0030 §3）。cli：CLI が送った ／ inferred：push されたコミットから補った
ALTER TABLE session_commits ADD COLUMN source TEXT NOT NULL DEFAULT 'cli';

-- push した人（GitHub の数字の ID）。作成者が分からないコミットを、セッションの持ち主と結びつけるのに使う（ADR 0030 §3）
ALTER TABLE commit_refs ADD COLUMN pusher_github_id INTEGER;
