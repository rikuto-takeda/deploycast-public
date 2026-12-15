-- あと何日を、残りの作業量 ÷ 進むペースで出す（ADR 0023）。

-- 納期（任意の入力）。上書きせずに1行ずつ足し、最新の行を使う。due_on が NULL なら納期を消した
CREATE TABLE project_deadlines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id),
  due_on TEXT,                   -- 日付（日本時間、YYYY-MM-DD）
  entered_by TEXT NOT NULL REFERENCES users(id),
  entered_at TEXT NOT NULL
);
CREATE INDEX project_deadlines_project ON project_deadlines(project_id, id);

-- 毎日の予測に、あと何日の計算に使った値を足す（予測と実績を比べるため）
ALTER TABLE forecasts ADD COLUMN days_basis TEXT;             -- size / bottomup / pace
ALTER TABLE forecasts ADD COLUMN remaining_work_days REAL;
ALTER TABLE forecasts ADD COLUMN remaining_work_hours REAL;
ALTER TABLE forecasts ADD COLUMN work_frequency REAL;         -- 作業日数 ÷ 開始日から今日までの日数
ALTER TABLE forecasts ADD COLUMN weekday_profile TEXT;        -- 曜日ごと（0：日曜）の [{p, hours}] の JSON
ALTER TABLE forecasts ADD COLUMN pace_learned INTEGER;        -- 0：記録が少なく、毎日2時間の前提にした
ALTER TABLE forecasts ADD COLUMN hours_per_workday REAL;
ALTER TABLE forecasts ADD COLUMN fp_per_workday REAL;
ALTER TABLE forecasts ADD COLUMN prompts_per_fp REAL;
ALTER TABLE forecasts ADD COLUMN seconds_per_prompt REAL;
ALTER TABLE forecasts ADD COLUMN done_fp REAL;
ALTER TABLE forecasts ADD COLUMN open_fp REAL;
ALTER TABLE forecasts ADD COLUMN worked_days INTEGER;
ALTER TABLE forecasts ADD COLUMN start_date TEXT;
ALTER TABLE forecasts ADD COLUMN projected_finish TEXT;       -- 完了予定日（日本時間、YYYY-MM-DD）
ALTER TABLE forecasts ADD COLUMN deadline_on TEXT;
ALTER TABLE forecasts ADD COLUMN deadline_source TEXT;        -- user / milestone
ALTER TABLE forecasts ADD COLUMN days_left_spend REAL;        -- 前の式（あといくら ÷ 直近14日の1日あたりの利用額）
