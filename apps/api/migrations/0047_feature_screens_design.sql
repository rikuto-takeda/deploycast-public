-- 機能ごとの画面の数と、見た目の作り込みの度合い（ADR 0036 §3）。FP の数え直しで一緒に出す。
-- 列を足すだけで、前の版で数えた行は空（NULL）のまま残す
ALTER TABLE feature_fp_counts ADD COLUMN screens INTEGER;
-- standard（ふつう）/ high（作り込みが求められる）
ALTER TABLE feature_fp_counts ADD COLUMN design_level TEXT;
