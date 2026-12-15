-- 運営者の画面（/admin）へのアクセスの記録。運営者でない人が開こうとした記録も残す（不正なアクセスに気づくため）
-- IP は鍵付きのハッシュにして、元の値は持たない
CREATE TABLE admin_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT,
  github_login TEXT,
  path TEXT NOT NULL,
  outcome TEXT NOT NULL,       -- allowed / denied / reauth
  ip_hash TEXT,
  at TEXT NOT NULL
);
CREATE INDEX admin_audit_at ON admin_audit(at);
