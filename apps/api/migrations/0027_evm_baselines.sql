-- 予定・出来高・実コスト（PV・EV・AC。ADR 0024）。

-- 予定（PV）のベースライン。最初に出せた日と、要件定義書の版・納期が変わったときに1行足す（消さない）。
-- PV ＝ 基準の日の EV ＋（BAC − 基準の日の EV）× 基準の日から予定の完了日までに配った割合（曜日ごとの作業する確率で配る）
CREATE TABLE evm_baselines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id),
  created_at TEXT NOT NULL,
  reason TEXT NOT NULL,              -- initial / wbs / deadline
  wbs_version_id TEXT,
  start_on TEXT NOT NULL,            -- 基準の日（日本時間、YYYY-MM-DD）
  finish_on TEXT NOT NULL,           -- 予定の完了日
  finish_source TEXT NOT NULL,       -- deadline（納期まで）/ forecast（その日の完了予定日まで）
  deadline_on TEXT,
  bac_ai_micro INTEGER,              -- AI の料金の見積もりの合計
  bac_human_seconds INTEGER,         -- 人の時間の見積もりの合計（ボトムアップの分）
  ev_ai_start_micro INTEGER NOT NULL,
  ev_human_start_seconds INTEGER NOT NULL,
  weekday_p TEXT NOT NULL,           -- 曜日ごと（0：日曜）の作業する確率の JSON
  method_version TEXT NOT NULL
);
CREATE INDEX evm_baselines_project ON evm_baselines(project_id, id);

-- 毎日の予測に、その日の PV・EV・AC（AI の料金と人の時間）を足す
ALTER TABLE forecasts ADD COLUMN evm_baseline_id INTEGER;
ALTER TABLE forecasts ADD COLUMN bac_ai_micro INTEGER;
ALTER TABLE forecasts ADD COLUMN pv_ai_micro INTEGER;
ALTER TABLE forecasts ADD COLUMN ev_ai_micro INTEGER;
ALTER TABLE forecasts ADD COLUMN bac_human_seconds INTEGER;
ALTER TABLE forecasts ADD COLUMN pv_human_seconds INTEGER;
ALTER TABLE forecasts ADD COLUMN ev_human_seconds INTEGER;
ALTER TABLE forecasts ADD COLUMN ac_human_seconds INTEGER;
