/**
 * プロンプトを「新規指示・人の却下による修正・仕様変更・その他」に分ける（ADR 0015）。
 *
 * - PC の中（CLI）でキーワードと「直前と同じ作業か」を見て、やり直しの候補だけを送る
 * - 送るのは先頭 PROMPT_TEXT_MAX 文字だけで、秘密らしい文字列は伏せ字にしてから送る
 * - サーバーは Jev で分けたらすぐ文章を捨て、分類だけを残す
 */
import { z } from "zod";

export const PROMPT_TEXT_MAX = 1_000;

/** やり直しを示すキーワード。足したら版（PROMPT_RULES_VERSION）を上げる */
export const PROMPT_RULES_VERSION = "2026-10-08.1";
export const REWORK_KEYWORDS = [
  "違う",
  "ちがう",
  "違います",
  "そうじゃない",
  "そうではなく",
  "じゃなくて",
  "ではなく",
  "動かない",
  "動きません",
  "動作しない",
  "うまくいかない",
  "うまく行かない",
  "表示されない",
  "反映されない",
  "エラー",
  "失敗",
  "落ちる",
  "落ちた",
  "壊れ",
  "バグ",
  "おかしい",
  "直して",
  "直してください",
  "修正して",
  "修正してください",
  "やり直",
  "戻して",
  "元に戻",
  "取り消",
  "間違",
  "まだ",
  "変わってない",
  "変わっていない",
  "できてない",
  "できていない",
  "not working",
  "doesn't work",
  "does not work",
  "didn't work",
  "broken",
  "error",
  "failed",
  "failing",
  "wrong",
  "fix",
  "revert",
  "undo",
  "still",
] as const;

const ASCII_WORD = /^[a-z' ]+$/;

/** キーワードに当たるか。英語は単語の境目で見る（"prefix" の "fix" に当てない） */
export function matchesReworkKeyword(text: string): boolean {
  const lower = text.toLowerCase();
  for (const k of REWORK_KEYWORDS) {
    if (ASCII_WORD.test(k)) {
      if (new RegExp(`(?:^|[^a-z])${k}(?:$|[^a-z])`).test(lower)) return true;
    } else if (lower.includes(k)) {
      return true;
    }
  }
  return false;
}

const SECRET_PATTERNS: RegExp[] = [
  // よくあるキーの形（sk-…、ghp_…、xoxb-…、AKIA…、dc_… など）
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}\b/g,
  /\bxox[abposr]-[A-Za-z0-9-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\batk_[A-Za-z0-9_-]{10,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  // key=value 形式のパスワード・トークン
  /\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|パスワード)(\s*[:=：]\s*)\S+/gi,
  // メールアドレス
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  // 長い16進・Base64 の塊（ハッシュ・鍵らしいもの）
  /\b[A-Fa-f0-9]{32,}\b/g,
  /\b[A-Za-z0-9+/]{40,}={0,2}/g,
];

/** 秘密らしい文字列を伏せ字にして、先頭 PROMPT_TEXT_MAX 文字に切る */
export function maskPrompt(text: string): string {
  let out = text;
  for (const p of SECRET_PATTERNS) {
    out = out.replace(p, (_m, key?: string, sep?: string) => (typeof key === "string" && typeof sep === "string" ? `${key}${sep}[伏せ字]` : "[伏せ字]"));
  }
  return Array.from(out).slice(0, PROMPT_TEXT_MAX).join("");
}

/** プロンプトがやり直しの候補になった理由。none は候補でない（ルールで新規指示）、not_sent は候補だが送らなかった */
export const PROMPT_CHECKS = ["none", "keyword", "same_work", "not_sent"] as const;
export type PromptCheck = (typeof PROMPT_CHECKS)[number];

export const PROMPT_INTENTS = ["new", "human_fix", "spec_change", "other"] as const;
export type PromptIntent = (typeof PROMPT_INTENTS)[number];

export const promptIntentRequestSchema = z.object({
  sessionId: z.string().min(1).max(100),
  items: z
    .array(
      z.object({
        turnIndex: z.number().int().min(0).max(1_000_000),
        startedAt: z.iso.datetime({ offset: true }),
        trigger: z.enum(["keyword", "same_work"]),
        text: z.string().min(1).max(PROMPT_TEXT_MAX * 2),
      }),
    )
    .min(1)
    .max(20),
});
export type PromptIntentRequest = z.infer<typeof promptIntentRequestSchema>;
