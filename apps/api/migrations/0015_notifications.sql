-- 週次サマリー（Slack）と、GitHub への書き戻し（PR へのコストのコメント）。要件定義書 §3.2・§4.4。フェーズ4

-- ユーザーごとの通知の設定。Slack の Incoming Webhook の URL は暗号化して持つ
CREATE TABLE notify_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  slack_webhook_enc TEXT,
  weekly INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

-- 週次サマリーを送った記録（同じ週に2回送らない）
CREATE TABLE weekly_summaries (
  user_id TEXT NOT NULL REFERENCES users(id),
  week TEXT NOT NULL,             -- 週の初め（UTC の月曜日、YYYY-MM-DD）
  status TEXT NOT NULL,           -- sent / failed
  sent_at TEXT NOT NULL,
  PRIMARY KEY (user_id, week)
);

-- リポジトリごとの設定。pr_comment が 1 なら、マージされた PR にコストのコメントを付ける（初期値はしない）
CREATE TABLE project_settings (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  pr_comment INTEGER NOT NULL DEFAULT 0,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

-- 付けたコメント（同じ PR に2回付けない）。status は posted / failed（権限がないなど）
CREATE TABLE pr_comments (
  project_id TEXT NOT NULL,
  pr_number INTEGER NOT NULL,
  status TEXT NOT NULL,
  comment_id INTEGER,
  cost_micro INTEGER,
  posted_at TEXT NOT NULL,
  PRIMARY KEY (project_id, pr_number)
);
