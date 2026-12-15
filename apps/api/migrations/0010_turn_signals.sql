-- ターンごとのモード・コマンド・推論設定（ADR 0014）と、やり直しの種類（ADR 0015）。送信データの schemaVersion 4。
-- 古い CLI からのセッションは NULL（「使っていない」と「記録していない」を区別する）

-- ターンを始めたコマンド。最初からあるコマンドの名前か custom（自作のコマンドの名前は保存しない）
ALTER TABLE session_turns ADD COLUMN command TEXT;
-- コマンドの引数。決まった言葉（on / off / clear など）か、文章があったことを示す text
ALTER TABLE session_turns ADD COLUMN command_arg TEXT;
ALTER TABLE session_turns ADD COLUMN plan_mode INTEGER;
ALTER TABLE session_turns ADD COLUMN goal_active INTEGER;
-- ユーザーのプロンプトなしに続いた回数（Goal・Stop hook などによる自動の続き）
ALTER TABLE session_turns ADD COLUMN continuations INTEGER;
-- fast で処理した API 呼び出しの数
ALTER TABLE session_turns ADD COLUMN fast_requests INTEGER;
-- 推論設定（low / medium / high など）
ALTER TABLE session_turns ADD COLUMN effort TEXT;
-- AI の自己修正：失敗したツール呼び出しの後に、続けてツールを呼んだ回数（ADR 0015）
ALTER TABLE session_turns ADD COLUMN self_corrections INTEGER;
-- プロンプトがやり直しの候補になったか（none / keyword / same_work / not_sent）
ALTER TABLE session_turns ADD COLUMN prompt_check TEXT;

-- プロンプトの分類（ADR 0015）。文章は保存しない。セッションを送り直しても消えないよう、session_turns とは別に持つ
CREATE TABLE turn_intents (
  session_id TEXT NOT NULL REFERENCES sessions(id),
  turn_index INTEGER NOT NULL,
  intent TEXT NOT NULL,          -- new / human_fix / spec_change / other
  confidence REAL,
  trigger TEXT NOT NULL,         -- keyword / same_work
  model_id TEXT NOT NULL,
  prompt_version TEXT NOT NULL,
  classified_at TEXT NOT NULL,
  PRIMARY KEY (session_id, turn_index)
);

-- 機能ごとに、CLI からの判定と Git からの信号を並べる（ADR 0015 §4）。記録がなければ NULL
ALTER TABLE feature_actuals ADD COLUMN turns INTEGER;
ALTER TABLE feature_actuals ADD COLUMN turns_human_fix INTEGER;
ALTER TABLE feature_actuals ADD COLUMN turns_spec_change INTEGER;
ALTER TABLE feature_actuals ADD COLUMN self_corrections INTEGER;
-- PR の修正依頼の数
ALTER TABLE feature_actuals ADD COLUMN git_changes_requested INTEGER;
-- CI の失敗の数（機能の PR、または機能のコミットに対するもの）
ALTER TABLE feature_actuals ADD COLUMN git_ci_failures INTEGER;
-- revert された PR の数
ALTER TABLE feature_actuals ADD COLUMN git_reverts INTEGER;
-- 作業期間中に要件定義書が更新された（WBS の版が作られた）回数
ALTER TABLE feature_actuals ADD COLUMN spec_updates INTEGER;
