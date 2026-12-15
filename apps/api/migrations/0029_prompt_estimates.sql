-- プロンプト回数で見積もる（ADR 0025）。

-- 機能ごとの見積もり（method = 'prompt'）に、X回（複雑度ごと）と区分を残す。
-- est_cost_micro：X回 × 1回あたりの AI コスト ／ est_minutes：X回 × 1回あたりの監督時間（分）
ALTER TABLE feature_estimates ADD COLUMN est_prompts REAL;
ALTER TABLE feature_estimates ADD COLUMN complexity_class TEXT;
ALTER TABLE feature_estimates ADD COLUMN model_version TEXT;

-- 毎日の予測に、見積もりに使った値（区分ごとの X回と出どころ、1回あたりの AI コスト・監督時間・AI の時間）を JSON で残す
ALTER TABLE forecasts ADD COLUMN prompt_rates TEXT;
