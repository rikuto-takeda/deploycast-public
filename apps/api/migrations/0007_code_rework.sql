-- 手戻りを、PC の中の git blame で行単位に測る（ADR 0013）。PR を使わない人でも測れるようにする。
-- ファイルパスと行の中身は持たない。行数とコミットハッシュだけ。

-- セッションのコミットごとの行数（送信データの commitStats）。古い CLI からは来ない
CREATE TABLE commit_stats (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  sha TEXT NOT NULL,
  authored_at TEXT NOT NULL,
  lines_added INTEGER NOT NULL,
  lines_deleted INTEGER NOT NULL,
  -- 書き換えた・消した元の行のうち、決まった日数（rules_version の決まり）以内に書かれた行
  recent_replaced INTEGER NOT NULL,
  -- それより古い行
  older_replaced INTEGER NOT NULL,
  truncated INTEGER NOT NULL,
  rules_version TEXT NOT NULL,
  PRIMARY KEY (session_id, sha)
);
CREATE INDEX commit_stats_sha ON commit_stats(sha);

-- 手戻りの行を書いた元のコミットごとの行数
CREATE TABLE commit_rework (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  sha TEXT NOT NULL,
  origin_sha TEXT NOT NULL,
  lines INTEGER NOT NULL,
  PRIMARY KEY (session_id, sha, origin_sha)
);
CREATE INDEX commit_rework_origin ON commit_rework(origin_sha);

-- 機能ごとの手戻り。手戻りの記録がまだない機能は NULL（「0行」と「記録していない」を区別する）
ALTER TABLE feature_actuals ADD COLUMN lines_written INTEGER;
-- 同じセッションの中での書き直し（AI のやり直しと重なる）
ALTER TABLE feature_actuals ADD COLUMN rework_same_session INTEGER;
-- 同じ機能の、別のセッションでの書き直し
ALTER TABLE feature_actuals ADD COLUMN rework_same_feature INTEGER;
-- 別の機能（または一覧にない作業）での書き直し
ALTER TABLE feature_actuals ADD COLUMN rework_other INTEGER;
