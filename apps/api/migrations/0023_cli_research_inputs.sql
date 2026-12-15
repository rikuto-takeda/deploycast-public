-- CLI から送る研究用のデータの残り（schemaVersion 5。ADR 0010 §7）。古い CLI からは来ないので NULL

-- ターンごとの推論トークン、サブエージェント分の内訳、コンテキストの圧縮（PreCompact）の回数
ALTER TABLE session_turns ADD COLUMN thinking_tokens INTEGER;
ALTER TABLE session_turns ADD COLUMN subagent_input_tokens INTEGER;        -- 入力（キャッシュ書き込みを含む）
ALTER TABLE session_turns ADD COLUMN subagent_cache_read_tokens INTEGER;
ALTER TABLE session_turns ADD COLUMN subagent_output_tokens INTEGER;
ALTER TABLE session_turns ADD COLUMN compactions INTEGER;
ALTER TABLE session_turns ADD COLUMN auto_compactions INTEGER;

-- やり直しの候補のプロンプトを分類のために送る設定（atoikura prompt-text on|off）の、そのセッションの時点の値
ALTER TABLE sessions ADD COLUMN prompt_text_enabled INTEGER;

-- コミットごとの変更したファイルの数（数えないファイルを除く。ファイル名は送らない）
ALTER TABLE commit_stats ADD COLUMN files_changed INTEGER;

-- 依存関係のファイルから判定したフレームワーク（一覧にある名前だけ）。リポジトリ全体の行数と同じく1日1回まで
CREATE TABLE repo_frameworks (
  project_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  taken_at TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  framework TEXT NOT NULL,
  rules_version TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (project_id, head_sha, framework)
);

-- 機能ごとの実績：変更したファイルの数（コミットごとの数の合計。同じファイルを何度変えても数える）、推論トークン、圧縮の回数
ALTER TABLE feature_actuals ADD COLUMN files_changed INTEGER;
ALTER TABLE feature_actuals ADD COLUMN thinking_tokens INTEGER;
ALTER TABLE feature_actuals ADD COLUMN compactions INTEGER;
ALTER TABLE feature_actuals ADD COLUMN auto_compactions INTEGER;
