-- 全体の月ごとの AI 利用料（上限の判定と、運営者の画面 /admin/ai-usage）を、期間だけで引くため
CREATE INDEX llm_usage_time ON llm_usage(created_at);
