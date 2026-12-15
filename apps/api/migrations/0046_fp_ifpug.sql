-- IFPUG の手順での FP の数え直し（ADR 0035）。これまでの FP（wbs_features・wbs_feature_sizes）は変えずに、並べて残す

-- 数え直し1回ごとの記録
CREATE TABLE fp_measurements (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  -- 数えた機能の一覧の版（その時点で一番新しい WBS の版）
  wbs_version_id TEXT,
  -- 方式の版（IFPUG_METHOD_VERSION）
  method_version TEXT NOT NULL,
  -- 読んだ文書のコミット
  source_commit_sha TEXT,
  -- queued / running / ok / failed / skipped
  status TEXT NOT NULL,
  error_kind TEXT,
  model_id TEXT,
  -- なぜ数えたか：initial（最初の WBS）/ update（差分）/ backfill（運営者が積んだ数え直し）
  trigger TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX fp_measurements_project ON fp_measurements(project_id, created_at);

-- 数え直しごと・機能ごとの要素の数と調整前 FP。上書きしない
CREATE TABLE feature_fp_counts (
  measurement_id TEXT NOT NULL REFERENCES fp_measurements(id),
  feature_id TEXT NOT NULL REFERENCES wbs_features(id),
  ei INTEGER NOT NULL,
  eo INTEGER NOT NULL,
  eq INTEGER NOT NULL,
  ilf INTEGER NOT NULL,
  eif INTEGER NOT NULL,
  -- 調整前 FP（要素ごとの複雑さから、IFPUG の重みでコードが計算）
  fp INTEGER NOT NULL,
  -- 要素ごとの名前と DET・RET・FTR・複雑さ（JSON を暗号化）
  detail_enc TEXT,
  PRIMARY KEY (measurement_id, feature_id)
);
CREATE INDEX feature_fp_counts_feature ON feature_fp_counts(feature_id);
