/** ユーザーの設定（表示の通貨、サイドバーから外したリポジトリ）。画面・共有リンク・週次サマリーで使う */
import { first } from "../db.ts";
import { type CurrencyPref, type MoneyFormat, moneyFormat } from "../views/format.ts";
import { currentFx } from "./fx.ts";

/** ユーザーの表示設定（今は通貨だけ）。レートは設定ではなく、毎日自動で取得したものを使う */
export function parseCurrencyCode(raw: string | null | undefined): CurrencyPref["code"] {
  try {
    return (JSON.parse(raw ?? "{}") as { currency?: unknown }).currency === "JPY" ? "JPY" : "USD";
  } catch {
    return "USD";
  }
}

/** サイドバーから外したリポジトリ（ユーザーの設定 hiddenProjects）。記録は消さず、表示だけを止める */
export function parseHiddenProjects(raw: string | null | undefined): string[] {
  try {
    const v = (JSON.parse(raw ?? "{}") as { hiddenProjects?: unknown }).hiddenProjects;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export async function userFormat(env: Env, userId: string): Promise<MoneyFormat> {
  const [row, fx] = await Promise.all([
    first<{ settings: string }>(env.DB, "SELECT settings FROM users WHERE id = ?", userId),
    currentFx(env),
  ]);
  return moneyFormat({ code: parseCurrencyCode(row?.settings), jpyPerUsd: fx.jpyPerUsd, rateDate: fx.source === "fallback" ? null : fx.rateDate });
}

