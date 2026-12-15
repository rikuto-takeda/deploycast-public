-- エージェントの機能の申告を、チャット（セッション）のターンに結びつけて残す（ADR 0019）。
-- CLI の hook が、アトイクラの MCP の declare_task / complete_task の呼び出しを見て送る。送られるのは番号と時刻だけ
CREATE TABLE session_feature_marks (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  idx INTEGER NOT NULL,
  turn_index INTEGER NOT NULL,
  -- 申告された機能の番号（wbs_features.ordinal）。受け取った時点で機能が見つからなければ feature_id は NULL
  feature_ordinal INTEGER NOT NULL,
  feature_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('declare', 'complete')),
  at TEXT NOT NULL,
  PRIMARY KEY (session_id, idx)
);
CREATE INDEX session_feature_marks_feature ON session_feature_marks(feature_id, at);
