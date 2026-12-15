-- 問い合わせ（2026-10-10。要件定義書 §4.6）。運営者だけが見る。研究には使わず、退会の消去（ADR 0017）で消す
CREATE TABLE inquiries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  category TEXT NOT NULL CHECK (category IN ('bug', 'feature', 'trouble', 'other')),
  body TEXT NOT NULL,
  -- どの画面から開いたか（サイト内のパスだけ。クエリは持たない）
  page_path TEXT,
  created_at TEXT NOT NULL,
  -- 運営者が「対応済み」にした時刻
  handled_at TEXT
);
CREATE INDEX inquiries_created ON inquiries(created_at);
CREATE INDEX inquiries_user ON inquiries(user_id, created_at);
