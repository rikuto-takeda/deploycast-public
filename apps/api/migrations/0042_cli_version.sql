-- 送ってきた DeployCast の CLI の版（ADR 0033）。自動更新のない古い版の利用者を見つけるため。古い CLI からは来ないので NULL
ALTER TABLE sessions ADD COLUMN cli_version TEXT;
