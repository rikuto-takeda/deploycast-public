-- タスクを WBS の機能にする（ADR 0012）。

-- 機能は版をまたいで同じ行を使う。要件定義書の差分で消えた機能は removed_at を入れる（行は消さない）
ALTER TABLE wbs_features ADD COLUMN removed_at TEXT;
-- ユーザーがタスクボードで直した状態（done / doing）。自動の判定より優先する
ALTER TABLE wbs_features ADD COLUMN user_state TEXT;
ALTER TABLE wbs_features ADD COLUMN user_state_at TEXT;
-- 自動の判定で完了になった時刻（研究用の完了・確定にも使う）
ALTER TABLE wbs_features ADD COLUMN auto_done_at TEXT;

-- コミットと機能の対応（ADR 0012 §2）。メッセージは保存しない
CREATE TABLE commit_feature_links (
  project_id TEXT NOT NULL,
  sha TEXT NOT NULL,
  feature_id TEXT,               -- NULL なら「一覧にない作業」
  confidence REAL,
  -- このコミットが機能の仕上げ・完成らしいか（Jev の noul。0〜1）
  finishing REAL,
  committed_at TEXT,
  model_id TEXT NOT NULL,
  linked_at TEXT NOT NULL,
  PRIMARY KEY (project_id, sha)
);
CREATE INDEX commit_feature_links_feature ON commit_feature_links(feature_id, committed_at);

-- ブランチと機能の対応。ブランチ名は sessions.branch に保存している（ADR 0004）
CREATE TABLE branch_feature_links (
  project_id TEXT NOT NULL,
  branch TEXT NOT NULL,
  feature_id TEXT,
  confidence REAL,
  model_id TEXT NOT NULL,
  linked_at TEXT NOT NULL,
  PRIMARY KEY (project_id, branch)
);

-- 前の版で読んだ文書のパス（リポジトリごとのソルト付きハッシュ）。差分の読み込みで「前に読んだ文書か」を判定する
ALTER TABLE wbs_versions ADD COLUMN docs_path_hashes TEXT NOT NULL DEFAULT '[]';

-- 要件定義書の差分を読み込む待ち（ADR 0011 §1）。最後のコミットから1時間、次のコミットがなければ読み込む
CREATE TABLE wbs_pending (
  project_id TEXT PRIMARY KEY,
  last_push_at TEXT NOT NULL,
  head_sha TEXT NOT NULL
);
