-- 有料機能と予測モデル（要件定義書 §8・§11 フェーズ6）

-- ユーザーのプラン（free / pro）。課金の仕組みを入れるまでは、運営者が手で変える
ALTER TABLE users ADD COLUMN plan TEXT NOT NULL DEFAULT 'free';

-- 予測モデルの版。確定した機能から学習した係数と、取っておいた機能での当たり具合を残す（前の版は消さない）
CREATE TABLE prediction_models (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,            -- loglinear（log(トークン) を FP・SP・分野・モデルで表す）
  target TEXT NOT NULL,          -- tokens_total
  features TEXT NOT NULL,        -- 使った説明変数の名前（JSON）
  coefficients TEXT NOT NULL,    -- 係数（JSON）
  train_size INTEGER NOT NULL,
  test_size INTEGER NOT NULL,
  mmre REAL,
  mdmre REAL,
  pred25 REAL,
  cutoff_at TEXT NOT NULL,       -- この時刻までに確定した機能だけで学習した
  method_version TEXT NOT NULL,
  trained_at TEXT NOT NULL
);
