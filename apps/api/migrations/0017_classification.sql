-- 分類の高度化（要件定義書 §4.1.4。フェーズ5）。Issue・PR の種類と分野を、ルールと Jev の両方で残して比べる
-- タイトル・本文は Jev への問い合わせにだけ使い、保存しない（ADR 0001・0011）
CREATE TABLE task_classifications (
  project_id TEXT NOT NULL,
  kind TEXT NOT NULL,              -- issue / pr
  number INTEGER NOT NULL,
  source TEXT NOT NULL,            -- rule / jev
  task_type TEXT,                  -- 判定できなければ NULL
  task_type_confidence REAL,
  domain TEXT,                     -- 判定できなければ NULL（unclassified も NULL にする）
  domain_confidence REAL,
  model_id TEXT,
  version TEXT NOT NULL,           -- ルールなら TAXONOMY_VERSION、Jev なら JEV_CLASSIFY_VERSION
  classified_at TEXT NOT NULL,
  PRIMARY KEY (project_id, kind, number, source)
);

-- Issue・PR の種類と分野を、どこから決めたか（rule / jev）。ルールで決まらないときだけ Jev の値で埋める
ALTER TABLE issues ADD COLUMN classified_by TEXT;
ALTER TABLE pull_requests ADD COLUMN classified_by TEXT;
