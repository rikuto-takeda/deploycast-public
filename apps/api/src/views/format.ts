/** 画面に出す数字の整形。専門用語は使わない（要件定義書 §9） */

/** 表示通貨（設定画面で選ぶ）と、円で表示するときの換算レート（毎日自動で更新。domain/fx.ts） */
export interface CurrencyPref {
  code: "USD" | "JPY";
  /** 1ドルあたりの円 */
  jpyPerUsd: number;
  /** レートの基準日。仮の値を使っているときは null */
  rateDate: string | null;
}

export const DEFAULT_CURRENCY: CurrencyPref = { code: "USD", jpyPerUsd: 150, rateDate: null };

/** 金額の整形。データはマイクロドルで持ち、表示するときだけ換算する */
export interface MoneyFormat {
  /** "$48.20" / "¥7,230" */
  money(micro: number): string;
  /** 見込みの金額は細かさを見せすぎない："約$72" / "約¥10,800" */
  approx(micro: number): string;
  /** 見込みの大きな数字用に、"約" を付けない形 */
  approxBare(micro: number): string;
  pref: CurrencyPref;
}

export function moneyFormat(pref: CurrencyPref = DEFAULT_CURRENCY): MoneyFormat {
  if (pref.code === "JPY") {
    const yen = (micro: number) => (micro / 1_000_000) * pref.jpyPerUsd;
    const approxBare = (micro: number) => {
      const v = yen(micro);
      const step = v >= 10_000 ? 100 : 10;
      return `¥${(Math.round(v / step) * step).toLocaleString("ja-JP")}`;
    };
    return {
      pref,
      money: (micro) => {
        const v = yen(micro);
        if (micro > 0 && v < 1) return "¥1未満";
        return `¥${Math.round(v).toLocaleString("ja-JP")}`;
      },
      approxBare,
      approx: (micro) => `約${approxBare(micro)}`,
    };
  }
  const approxBare = (micro: number) => {
    const dollars = micro / 1_000_000;
    return dollars < 10 ? `$${dollars.toFixed(1)}` : `$${Math.round(dollars).toLocaleString("en-US")}`;
  };
  return {
    pref,
    money: (micro) => {
      if (micro > 0 && micro < 10_000) return "$0.01未満";
      const dollars = micro / 1_000_000;
      return `$${dollars.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    },
    approxBare,
    approx: (micro) => `約${approxBare(micro)}`,
  };
}

/** 秒 → "3時間20分" / "45分" / "1分未満" */
export function duration(seconds: number): string {
  if (seconds < 60) return seconds === 0 ? "—" : "1分未満";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h === 0) return `${m}分`;
  return m === 0 ? `${h}時間` : `${h}時間${m}分`;
}

/** 日本時間の日付："10月31日" */
export function jpDate(iso: string): string {
  const d = new Date(Date.parse(iso) + 9 * 3600 * 1000);
  return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;
}

/** 日付（YYYY-MM-DD）："10月31日" */
export function jpDay(date: string): string {
  return `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`;
}

/** 日本時間の短い日付："10/31" */
export function shortDate(iso: string): string {
  const d = new Date(Date.parse(iso) + 9 * 3600 * 1000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

/** モデルIDを読みやすい名前に："claude-opus-5-5" → "Opus 5.5" */
export function modelLabel(modelId: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d+))?(?:-\d{8})?$/.exec(modelId);
  if (m === null) return modelId;
  const family = (m[1] ?? "").charAt(0).toUpperCase() + (m[1] ?? "").slice(1);
  return m[3] === undefined ? `${family} ${m[2]}` : `${family} ${m[2]}.${m[3]}`;
}

export function percent(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}
