-- 作業のペースをどの記録から学んだか（ADR 0027）。project：このリポジトリ ／ accounts：作業した人のすべてのリポジトリ ／ assumed：毎日2時間の前提
ALTER TABLE forecasts ADD COLUMN pace_source TEXT;
