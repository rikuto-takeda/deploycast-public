-- 要件定義書が見つからなかったあと、同じコミットで探し直した最後の日時（ADR 0011 §1）。
-- 同じコミットなら探し直しの版は残さないので、探し直しの間隔（10分）はこの日時から数える
ALTER TABLE wbs_versions ADD COLUMN searched_at TEXT;
