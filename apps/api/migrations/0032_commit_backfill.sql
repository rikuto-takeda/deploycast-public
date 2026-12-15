-- 入れる前のコミットの取り込み（ADR 0027）。
-- App を入れたとき（リポジトリを選んだとき）に、既定のブランチの過去のコミットを GitHub から取り込んだ行に 1 を付ける。
-- push の時刻（pushed_at）は分からないので、コミットの時刻を入れる。画面の「記録していない人」には数えない（入れる前の作業なので）
ALTER TABLE commit_refs ADD COLUMN backfilled INTEGER NOT NULL DEFAULT 0;
