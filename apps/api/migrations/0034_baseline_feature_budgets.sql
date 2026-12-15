-- 予定（PV）のベースラインに、機能ごとの予算額を固定して残す（ADR 0024）。
-- EV は、今の見積もりではなく、この予算額 × 進み具合（0/50/100）で数える。PV と EV を同じ金額の基準で比べるため
CREATE TABLE evm_baseline_features (
  baseline_id INTEGER NOT NULL REFERENCES evm_baselines(id),
  feature_id TEXT NOT NULL,
  budget_ai_micro INTEGER,           -- AI の料金の予算（マイクロドル）
  budget_human_seconds INTEGER,      -- 監督の時間の予算（秒）
  PRIMARY KEY (baseline_id, feature_id)
);
