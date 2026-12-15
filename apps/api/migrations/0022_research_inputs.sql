-- 研究に要るデータの残り（2026-10-08。ADR 0010 §7）

-- アンケート：エンジニア歴と、開発に使う AI の支払い方（サブスク／API／両方）
ALTER TABLE user_surveys ADD COLUMN engineer_years TEXT;   -- lt_1y / 1_3y / 3_10y / gt_10y
ALTER TABLE user_surveys ADD COLUMN ai_billing TEXT;       -- subscription / api / both

-- リポジトリの情報（要件定義書を読むときに GitHub から取る）
ALTER TABLE projects ADD COLUMN default_branch TEXT;
ALTER TABLE projects ADD COLUMN repo_created_at TEXT;
ALTER TABLE projects ADD COLUMN primary_language TEXT;
ALTER TABLE projects ADD COLUMN repo_info_at TEXT;

-- 要件定義書の版：読んだ文書（差分の読み込みでは差分）の文字数と、その版のコミットの日時
ALTER TABLE wbs_versions ADD COLUMN docs_chars INTEGER;
ALTER TABLE wbs_versions ADD COLUMN source_committed_at TEXT;

-- 要件定義書の差分で、どの機能が足された・変わった・消えたか（文章は残さない）
CREATE TABLE wbs_version_changes (
  wbs_version_id TEXT NOT NULL REFERENCES wbs_versions(id),
  feature_id TEXT NOT NULL REFERENCES wbs_features(id),
  change TEXT NOT NULL CHECK (change IN ('added', 'changed', 'removed')),
  PRIMARY KEY (wbs_version_id, feature_id)
);

-- 見積もりシステム自身のコスト：どの版の読み込みか（purpose に wbs_update・link_classify を足した）
ALTER TABLE llm_usage ADD COLUMN wbs_version_id TEXT;
CREATE INDEX llm_usage_wbs_version ON llm_usage(wbs_version_id);

-- ボトムアップの見積もりの工数（分）の履歴（差分で見積もりが変わったとき、前の値を残す）
ALTER TABLE feature_estimates ADD COLUMN est_minutes INTEGER;
