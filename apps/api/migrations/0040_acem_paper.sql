-- 論文どおりの ACEM（El-Ramly 2026、式2′・4・6・7・13・14。ADR 0032）を、今の ACEM（実測で補正したもの）と並べて計算する。
-- 機能ごとの実績に、論文の BaseTokens（持ち越した文脈を除いた入力）と、RF・CF を求めるための値を足す。
-- 論文のパイプラインはセッション、タスクは「同じ機能のターンが続いたまとまり（区間）」とみなす
ALTER TABLE feature_actuals ADD COLUMN paper_base_in INTEGER;   -- 1回目の作業の入力から、前の区間から持ち越した文脈を除いたもの
ALTER TABLE feature_actuals ADD COLUMN rej_outputs INTEGER;     -- 元の出力（人の却下による修正でないターン）
ALTER TABLE feature_actuals ADD COLUMN rej_episodes INTEGER;    -- 却下の回数（人の却下による修正が続いたまとまり）
ALTER TABLE feature_actuals ADD COLUMN rej_retries INTEGER;     -- 人の却下による修正のターン（再試行）
ALTER TABLE feature_actuals ADD COLUMN cf_sxy REAL;             -- 区間ごとの x(y−1) の和（x ＝ 順番 ÷ 区間の数、y ＝ 入力 ÷ 元の入力）
ALTER TABLE feature_actuals ADD COLUMN cf_sxx REAL;             -- x² の和
ALTER TABLE feature_actuals ADD COLUMN cf_sx REAL;              -- x の和（位置の平均に使う）
ALTER TABLE feature_actuals ADD COLUMN cf_segments INTEGER;     -- 区間の数

-- γ の版に、論文の CF と、RF・CF のもとになった値を残す（kind = 'paper'）
ALTER TABLE gamma_versions ADD COLUMN cf REAL;
ALTER TABLE gamma_versions ADD COLUMN rej_rate REAL;            -- r
ALTER TABLE gamma_versions ADD COLUMN retries REAL;             -- n
ALTER TABLE gamma_versions ADD COLUMN alpha REAL;               -- α
