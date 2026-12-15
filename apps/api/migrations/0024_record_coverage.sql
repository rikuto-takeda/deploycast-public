-- 記録の抜け（2026-10-09。ADR 0021）
-- push のコミットごとに、作成者（GitHub の数字の ID）・作成時刻・AI ツールとの共同作成かを残す。
-- 作成者のログイン名とコミットメッセージは保存しない
ALTER TABLE commit_refs ADD COLUMN author_github_id INTEGER;
ALTER TABLE commit_refs ADD COLUMN committed_at TEXT;
ALTER TABLE commit_refs ADD COLUMN coauthor_tool TEXT;
CREATE INDEX commit_refs_author ON commit_refs(project_id, author_github_id);

-- 機能ごとの記録の抜け。毎日の記録のときに、プロジェクトの分を計算し直して入れ替える。
-- 記録していない：そのコミットが CLI のセッションに出てこず、作成者がそのとき PC をつないでいなかった
CREATE TABLE feature_coverage (
  feature_id TEXT PRIMARY KEY REFERENCES wbs_features(id),
  project_id TEXT NOT NULL,
  commits INTEGER NOT NULL,
  -- 記録していない人のコミット
  commits_unrecorded INTEGER NOT NULL,
  -- そのうち AI ツールの Co-Authored-By があるもの（AI を使ったのに記録が抜けている）
  commits_unrecorded_ai INTEGER NOT NULL,
  -- 作成者が分からないコミット（GitHub のアカウントにつながっていないメールアドレス）
  commits_unknown_author INTEGER NOT NULL,
  authors INTEGER NOT NULL,
  authors_unrecorded INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX feature_coverage_project ON feature_coverage(project_id);
