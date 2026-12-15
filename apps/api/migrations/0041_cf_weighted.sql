-- 論文どおりの ACEM の CF（ADR 0032）：α をトークンの量で当てるため、区間の元の入力の合計を足す。
-- cf_sxy・cf_sxx・cf_sx の意味も変わる（Σ xB(T−B)・Σ (xB)²・Σ xB）。この列が NULL の行は前の版なので、γ の計算に使わない
ALTER TABLE feature_actuals ADD COLUMN cf_sb REAL;
