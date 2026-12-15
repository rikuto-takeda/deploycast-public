-- 機能ごとのプロンプト・監督時間・行数（研究用。ADR 0010 §5）。プロンプトはターン単位で機能に割り当てる（actuals.ts）

-- コミットごとの言語別の行数（CLI が数える。ファイル名は持たない）。古い CLI からは来ない
CREATE TABLE commit_lang_lines (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  sha TEXT NOT NULL,
  language TEXT NOT NULL,
  additions INTEGER NOT NULL,
  deletions INTEGER NOT NULL,
  PRIMARY KEY (session_id, sha, language)
);
CREATE INDEX commit_lang_lines_sha ON commit_lang_lines(sha);

-- 新規の指示（やり直し・仕様変更と分類されなかったプロンプト）。分類の記録がなければ NULL
ALTER TABLE feature_actuals ADD COLUMN turns_new INTEGER;
-- 1プロンプトあたりのトークン（入力＋キャッシュ＋出力）
ALTER TABLE feature_actuals ADD COLUMN turn_tokens_mean REAL;
ALTER TABLE feature_actuals ADD COLUMN turn_tokens_median REAL;
ALTER TABLE feature_actuals ADD COLUMN turn_tokens_sd REAL;
-- 1プロンプトあたりの AI への問い合わせ回数の平均
ALTER TABLE feature_actuals ADD COLUMN turn_requests_mean REAL;
-- 監督時間（AI の返答が終わってから次のプロンプトまで。30分を超える間は除く）
ALTER TABLE feature_actuals ADD COLUMN supervise_count INTEGER;
ALTER TABLE feature_actuals ADD COLUMN supervise_seconds REAL;
ALTER TABLE feature_actuals ADD COLUMN supervise_median REAL;
ALTER TABLE feature_actuals ADD COLUMN supervise_sd REAL;
-- 行数（記録だけ。予測には使わない）。lang_lines は [{language, additions, deletions}] の JSON
ALTER TABLE feature_actuals ADD COLUMN lines_added INTEGER;
ALTER TABLE feature_actuals ADD COLUMN lines_deleted INTEGER;
ALTER TABLE feature_actuals ADD COLUMN lang_lines TEXT;
