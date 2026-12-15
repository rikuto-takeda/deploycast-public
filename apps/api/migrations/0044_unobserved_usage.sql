-- 記録ツールが見ていなかった間の利用（ADR 0034）
-- このセッションで記録ツールが最初に hooks の知らせを受けた時刻。started_at がこれより前なら、それまでは見ていなかった（古い CLI からは来ないので NULL）
ALTER TABLE sessions ADD COLUMN observed_from TEXT;
-- ターンをどこから数えたか：hooks / transcript（会話の記録の行の種類と時刻から。hooks でしか分からない項目は NULL）。古い CLI からは来ないので NULL
ALTER TABLE session_turns ADD COLUMN source TEXT;
