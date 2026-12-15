-- 予定（PV）のベースラインを、見積もりの出どころが変わったときにも引き直す（ADR 0024）。
-- 出どころ：区分ごとの X回（仮の値か実績か）、1回あたりの AI の料金・監督時間がどこの実績か。
-- 古い行は NULL。次の毎日の予測で1度だけ引き直す（reason = estimate）
ALTER TABLE evm_baselines ADD COLUMN estimate_basis TEXT;
