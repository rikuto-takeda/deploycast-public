-- 研究データから外した機能（ADR 0011 §3 の追記）。実績は消さずに残し、確定させない（γ・予測モデル・見積もりの当たり具合に使わない）。
-- 例：1つの会話でいろいろな機能を作り、途中で1度だけ申告したため、会話全体がその機能の実績になった
ALTER TABLE wbs_features ADD COLUMN research_excluded_at TEXT;
ALTER TABLE wbs_features ADD COLUMN research_excluded_reason TEXT;
