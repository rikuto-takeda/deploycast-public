-- ユーザーごとの表示設定（通貨・換算レートなど）。JSON で持つ
ALTER TABLE users ADD COLUMN settings TEXT NOT NULL DEFAULT '{}';
