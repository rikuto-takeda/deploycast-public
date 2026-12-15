-- 退会（ADR 0017）。退会を受け付けたら withdrawn_at と purge_after（90日後）を入れ、
-- purge_after を過ぎたら毎日の定期処理で本人を特定する情報だけを消して purged_at を入れる。研究用のデータは残す
ALTER TABLE users ADD COLUMN withdrawn_at TEXT;
ALTER TABLE users ADD COLUMN purge_after TEXT;
ALTER TABLE users ADD COLUMN purged_at TEXT;
CREATE INDEX users_purge ON users(purge_after) WHERE purged_at IS NULL;
