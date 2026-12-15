-- サブスクで節約できた金額（ADR 0022）

-- 送信の時点のサブスクのプラン（CLI が PC の設定ファイルから読んだ名前。packages/shared/src/subscriptions.ts の一覧）。
-- 古い CLI・読めなかったときは NULL
ALTER TABLE sessions ADD COLUMN subscription TEXT;
CREATE INDEX sessions_user_started ON sessions(user_id, started_at);

-- 設定で選んだプラン・月額。自動で読んだものより優先する。時給と同じく上書きせず1行ずつ足す
-- plan：auto（自動に戻す）／プランの名前／custom（monthly_amount と currency を使う）
CREATE TABLE subscription_settings (
  user_id TEXT NOT NULL REFERENCES users(id),
  tool_name TEXT NOT NULL CHECK (tool_name IN ('claude-code', 'codex')),
  plan TEXT NOT NULL,
  monthly_amount INTEGER,            -- custom のとき、月額のマイクロ単位（ドルならマイクロドル、円ならマイクロ円）
  currency TEXT CHECK (currency IN ('USD', 'JPY')),
  entered_at TEXT NOT NULL
);
CREATE INDEX subscription_settings_user ON subscription_settings(user_id, tool_name, entered_at);
