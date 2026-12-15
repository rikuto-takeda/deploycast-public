/**
 * ブランチ名・コミットメッセージ・PR本文から Issue 番号を抜き出す（要件定義書 §4.1.3）。
 * コミットメッセージや本文は、この関数に通したあと保存しない。
 */

const DATE_LIKE = /^\d{4}[-_.]\d{1,2}(?:\D|$)/;

/**
 * ブランチ名から Issue 番号を抜き出す。見つからなければ null。
 *
 * 認識する形：`123-fix-login`、`feature/123-login`、`feature/#123`、`issue-123`、`gh-123`
 * 認識しない形：`fix-404-page`（先頭・区切り直後でない数字）、`release/2026-10`（日付）
 */
export function issueNumberFromBranch(branch: string): number | null {
  const name = branch.trim();

  const hash = /#(\d+)/.exec(name);
  if (hash?.[1] !== undefined) return toIssueNumber(hash[1]);

  const keyword = /(?:^|[/_-])(?:issues?|gh)[-_]?(\d+)(?=$|[-_/])/i.exec(name);
  if (keyword?.[1] !== undefined) return toIssueNumber(keyword[1]);

  for (const segment of name.split("/")) {
    if (DATE_LIKE.test(segment)) continue;
    const leading = /^(\d+)(?=$|[-_])/.exec(segment);
    if (leading?.[1] !== undefined) return toIssueNumber(leading[1]);
  }
  return null;
}

export interface IssueRefs {
  /** `Closes #123` などで閉じる宣言をしている Issue */
  closes: number[];
  /** それ以外で言及している Issue */
  mentions: number[];
}

/** コミットメッセージ・PR本文から Issue 番号を抜き出す。同じリポジトリ内の参照（`#123`）だけを対象にする */
export function issueRefsFromText(text: string): IssueRefs {
  const closes = new Set<number>();
  const mentions = new Set<number>();
  const closing = /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d+)/gi;
  for (const m of text.matchAll(closing)) {
    const n = toIssueNumber(m[1] ?? "");
    if (n !== null) closes.add(n);
  }
  for (const m of text.matchAll(/(?:^|[^\w/])#(\d+)\b/g)) {
    const n = toIssueNumber(m[1] ?? "");
    if (n !== null && !closes.has(n)) mentions.add(n);
  }
  return { closes: [...closes], mentions: [...mentions] };
}

function toIssueNumber(digits: string): number | null {
  const n = Number.parseInt(digits, 10);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
