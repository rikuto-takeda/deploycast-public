-- 研究用の機能の状態の履歴と、プロンプト（ターン）ごとの機能・種別（2026-10-08）。
-- 状態は画面では毎回計算するので、毎日の記録のときに、前の記録から変わったものだけを1行ずつ足す（消さない）。
-- 着手日時（最初の作業中）、完了日時と根拠（source）、完了のあとに作業中へ戻った回数は、ここから出す
CREATE TABLE feature_state_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  feature_id TEXT NOT NULL REFERENCES wbs_features(id),
  project_id TEXT NOT NULL,
  -- candidate：完了候補（作業中のうち、エージェントの完了の申告の push 待ち、または仕上げらしいコミットがあり7日たっていない）
  state TEXT NOT NULL CHECK (state IN ('todo', 'doing', 'candidate', 'done')),
  -- 状態をどう決めたか（user / issue / agent / auto / activity）
  source TEXT NOT NULL,
  -- その状態になった時刻の目安（完了なら完了の時刻、作業中なら最初の作業）。分からなければ記録した時刻
  at TEXT NOT NULL,
  recorded_at TEXT NOT NULL
);
CREATE INDEX feature_state_events_feature ON feature_state_events(feature_id, id);

-- プロンプト（ターン）ごとの機能と種別。毎日の記録のときに、プロジェクトの分を計算し直して入れ替える
CREATE TABLE turn_features (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  turn_index INTEGER NOT NULL,
  project_id TEXT NOT NULL,
  -- 機能が分からなければ NULL（一覧にない作業）
  feature_id TEXT,
  -- 割り当て方：mark（エージェントの申告）／ commit（そのあとのコミットの機能）／ session（セッションの機能）／ none
  method TEXT NOT NULL,
  -- 割り当ての確からしさ（申告は 1、コミットはコミットの対応づけの確からしさ。分からなければ NULL）
  confidence REAL,
  -- その機能が一度完了したあとのプロンプトか（完了後の手戻り）
  after_done INTEGER NOT NULL,
  -- プロンプトの種別（new / human_fix / spec_change / other）。分からなければ NULL
  intent TEXT,
  -- 種別の決め方：jev（Jev で分類）／ rule（やり直しの候補でない）／ not_sent（候補だが送信が off）／ pending（候補だがまだ分類していない）／ unknown（古い CLI）
  intent_method TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  PRIMARY KEY (session_id, turn_index)
);
CREATE INDEX turn_features_feature ON turn_features(feature_id);
CREATE INDEX turn_features_project ON turn_features(project_id);
