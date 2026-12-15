-- 機能の規模（調整前 FP の内訳・調整前 FP・SP）の履歴（ADR 0010 §7 追記 2026-11-06）
-- これまでは要件定義書の差分で見積もりが変わると、wbs_features の値を上書きして、前の値が残らなかった。
-- AI が規模を出すたびに（最初の読み込み・差分で変わったとき）1行ずつ残す。いちばん古い行が、最初に出した値
CREATE TABLE wbs_feature_sizes (
  feature_id TEXT NOT NULL REFERENCES wbs_features(id),
  wbs_version_id TEXT NOT NULL REFERENCES wbs_versions(id),
  recorded_at TEXT NOT NULL,
  -- estimated：AI が出した値そのもの（内訳あり）
  -- recovered：上書きで消えた値を、その間に出した見積もり（fp_simple・sp のトークン ÷ γ）から逆算した値（合計だけ。内訳はない）
  -- lost：上書きで消え、逆算もできない（値は NULL。変わったことだけがわかる）
  source TEXT NOT NULL CHECK (source IN ('estimated', 'recovered', 'lost')),
  fp_ei INTEGER, fp_eo INTEGER, fp_eq INTEGER, fp_ilf INTEGER, fp_eif INTEGER,
  fp_complexity TEXT,
  fp REAL,                       -- 調整前 FP（内訳 × 複雑さの重み。重みが変わっても、その時の値を残す）
  story_points REAL,
  PRIMARY KEY (feature_id, wbs_version_id)
);
CREATE INDEX wbs_feature_sizes_time ON wbs_feature_sizes(feature_id, recorded_at);

-- これまでの分を埋める。機能ごとに「作った版」と「変わった版」を時刻順に並べ、
-- いちばん新しい版は今の値（estimated）、それより前の版は、次の版までに出した見積もりから逆算する
INSERT INTO wbs_feature_sizes (feature_id, wbs_version_id, recorded_at, source, fp_ei, fp_eo, fp_eq, fp_ilf, fp_eif, fp_complexity, fp, story_points)
WITH pts AS (
  SELECT f.id AS feature_id, f.wbs_version_id AS vid, v.created_at AS at
    FROM wbs_features f JOIN wbs_versions v ON v.id = f.wbs_version_id
  UNION
  SELECT c.feature_id, c.wbs_version_id, v.created_at
    FROM wbs_version_changes c JOIN wbs_versions v ON v.id = c.wbs_version_id
   WHERE c.change = 'changed'
),
seq AS (
  SELECT feature_id, vid, at, LEAD(at) OVER (PARTITION BY feature_id ORDER BY at) AS next_at FROM pts
),
latest AS (
  SELECT s.feature_id, s.vid, s.at, f.fp_ei, f.fp_eo, f.fp_eq, f.fp_ilf, f.fp_eif, f.fp_complexity, f.story_points,
         CASE f.fp_complexity
           WHEN 'low' THEN f.fp_ei * 3 + f.fp_eo * 4 + f.fp_eq * 3 + f.fp_ilf * 7 + f.fp_eif * 5
           WHEN 'average' THEN f.fp_ei * 4 + f.fp_eo * 5 + f.fp_eq * 4 + f.fp_ilf * 10 + f.fp_eif * 7
           WHEN 'high' THEN f.fp_ei * 6 + f.fp_eo * 7 + f.fp_eq * 6 + f.fp_ilf * 15 + f.fp_eif * 10
         END AS fp
    FROM seq s JOIN wbs_features f ON f.id = s.feature_id
   WHERE s.next_at IS NULL
),
older AS (
  SELECT s.feature_id, s.vid, s.at,
         (SELECT ROUND(CAST(e.est_tokens_in AS REAL) / g.gamma_in, 2) FROM feature_estimates e JOIN gamma_versions g ON g.id = e.gamma_version_id
           WHERE e.feature_id = s.feature_id AND e.method = 'fp_simple' AND e.estimated_at >= s.at AND e.estimated_at < s.next_at AND g.gamma_in > 0
           ORDER BY e.estimated_at LIMIT 1) AS fp,
         (SELECT ROUND(CAST(e.est_tokens_in AS REAL) / g.gamma_in, 2) FROM feature_estimates e JOIN gamma_versions g ON g.id = e.gamma_version_id
           WHERE e.feature_id = s.feature_id AND e.method = 'sp' AND e.estimated_at >= s.at AND e.estimated_at < s.next_at AND g.gamma_in > 0
           ORDER BY e.estimated_at LIMIT 1) AS story_points
    FROM seq s
   WHERE s.next_at IS NOT NULL
)
SELECT feature_id, vid, at, 'estimated' AS source, fp_ei, fp_eo, fp_eq, fp_ilf, fp_eif, fp_complexity, fp, story_points FROM latest
UNION ALL
SELECT feature_id, vid, at, CASE WHEN fp IS NULL AND story_points IS NULL THEN 'lost' ELSE 'recovered' END AS source,
       NULL, NULL, NULL, NULL, NULL, NULL, fp, story_points FROM older;
