-- AI が動いていた時間（ADR 0010 §5）。
-- ターンごとに、許可を求めてから人が答えるまでの時間と、最後に hook が来た時刻（中断したターンの終わりの目安）を残す。古い CLI からは来ないので NULL
ALTER TABLE session_turns ADD COLUMN permission_wait_seconds INTEGER;
ALTER TABLE session_turns ADD COLUMN last_event_at TEXT;

-- 機能ごとの、AI が動いていた時間（ターンの開始〜終わり − 許可待ち）。
-- 終わりの時刻がなく最後の hook の時刻で代えたターンと、どちらもなく数えられなかったターンの数も残す
ALTER TABLE feature_actuals ADD COLUMN ai_seconds INTEGER;
ALTER TABLE feature_actuals ADD COLUMN ai_permission_wait_seconds INTEGER;
ALTER TABLE feature_actuals ADD COLUMN ai_turns_estimated INTEGER;
ALTER TABLE feature_actuals ADD COLUMN ai_turns_unknown INTEGER;
