-- 機能ごとの実績（ACEM の γ を求めるため。ADR 0011 §1.1）。
-- 画面と同じ割り当て（コミット → ブランチ → Issue・PR）で、毎日の予測の記録のときに計算し直す。
CREATE TABLE feature_actuals (
  feature_id TEXT PRIMARY KEY REFERENCES wbs_features(id),
  project_id TEXT NOT NULL,
  sessions INTEGER NOT NULL,
  active_seconds INTEGER NOT NULL,
  -- 入力はキャッシュの読み書きを含む合計
  tokens_in INTEGER NOT NULL,
  tokens_out INTEGER NOT NULL,
  cost_micro INTEGER NOT NULL,
  -- 1回目の作業のトークン：却下の信号（中断・完了しなかったツール・自動拒否）がないターンの分。
  -- ターンごとのトークンがない古い記録は、全体をそのまま入れる（base_known = 0）
  base_tokens_in INTEGER NOT NULL,
  base_tokens_out INTEGER NOT NULL,
  base_known INTEGER NOT NULL,
  -- 一番使ったモデル（出力トークン）
  main_model TEXT,
  first_activity_at TEXT,
  last_activity_at TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX feature_actuals_project ON feature_actuals(project_id);

-- ACEM の γ では、やり直し係数 RF（全体 ÷ 1回目の作業）も一緒に残す
ALTER TABLE gamma_versions ADD COLUMN rf REAL;
