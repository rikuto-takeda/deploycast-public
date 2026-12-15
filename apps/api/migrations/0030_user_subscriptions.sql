-- サブスクを複数登録できるようにする（ADR 0026）。
-- ツールごとに1つ選ぶ形（subscription_settings。ADR 0022）をやめ、サービス（Claude・ChatGPT）ごとに何件でも登録できるようにする。
-- 0025 はまだ本番に入れていないので、前の表は移さずに消す

DROP TABLE IF EXISTS subscription_settings;

CREATE TABLE user_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL REFERENCES users(id),
  service TEXT NOT NULL CHECK (service IN ('claude', 'chatgpt')),
  plan TEXT NOT NULL,                -- プランの名前（packages/shared/src/subscriptions.ts）／ custom（monthly_amount と currency を使う）
  monthly_amount INTEGER,            -- custom のとき、月額のマイクロ単位（ドルならマイクロドル、円ならマイクロ円）
  currency TEXT CHECK (currency IN ('USD', 'JPY')),
  start_month TEXT,                  -- 契約を始めた月（YYYY-MM）。NULL なら区切らない
  end_month TEXT,                    -- 解約した月（YYYY-MM。その月までは数える）。NULL なら契約中
  created_at TEXT NOT NULL,
  removed_at TEXT                    -- 登録の間違いで削除した（計算に使わない。行は残す）
);
CREATE INDEX user_subscriptions_user ON user_subscriptions(user_id, id);
