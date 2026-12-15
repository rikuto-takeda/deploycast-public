/**
 * 要件定義書が書き換えられたときに、変わったところ（差分）だけを AI に読ませる（ADR 0011 §1）。
 *
 * - 前の版で読んだコミットから今のコミットまでを、GitHub の比較 API（Contents: Read）で取る
 * - 前の版で読んだ文書（と、新しく見つかった要件定義らしい文書）の変更だけを残す
 * - 比較 API が差分（patch）を返さないとき（大きすぎる・文字コードの問題など）は、前後の中身を取ってコードで差分を作る
 * 差分を作るところまでは AI を使わない。
 */

export interface CompareFile {
  filename: string;
  status: string; // added / modified / removed / renamed / copied / changed / unchanged
  patch?: string;
  previous_filename?: string;
}

export interface DocChange {
  path: string;
  previousPath: string | null;
  status: "added" | "modified" | "removed" | "renamed";
  /** unified diff の hunk。null なら、比較 API が返さなかったので前後の中身から作る必要がある */
  patch: string | null;
}

/**
 * 比較 API のファイル一覧から、見積もりに関係する文書の変更だけを取り出す。
 * @param tracked 前の版で読んだ文書のパス
 * @param isNewDoc 前の版になかった文書を、要件定義らしいとみなすか（discover.ts の点数で判定する）
 */
export function docChanges(files: CompareFile[], tracked: Set<string>, isNewDoc: (path: string) => boolean): DocChange[] {
  const out: DocChange[] = [];
  for (const f of files) {
    const prev = f.previous_filename ?? null;
    const wasTracked = tracked.has(f.filename) || (prev !== null && tracked.has(prev));
    if (!wasTracked && !(f.status === "added" && isNewDoc(f.filename)) && !(f.status === "renamed" && isNewDoc(f.filename))) continue;
    const status = f.status === "added" || f.status === "removed" || f.status === "renamed" ? f.status : "modified";
    if (f.status === "unchanged") continue;
    out.push({ path: f.filename, previousPath: prev, status, patch: f.patch ?? null });
  }
  return out;
}

/** 前後の中身から、行単位の差分（unified diff の hunk）を作る。比較 API が patch を返さなかったときに使う */
export function lineDiff(oldText: string, newText: string, context = 3): string {
  const a = oldText.replace(/\r\n/g, "\n").split("\n");
  const b = newText.replace(/\r\n/g, "\n").split("\n");
  // 先頭と末尾の同じ行は飛ばす（多くの書き換えは一部だけなので、ここで大半が片付く）
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  if (start === endA && start === endB) return "";
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  const ops = midA.length * midB.length <= 4_000_000 ? lcsOps(midA, midB) : [...midA.map((l) => `-${l}`), ...midB.map((l) => `+${l}`)];
  const before = a.slice(Math.max(0, start - context), start).map((l) => ` ${l}`);
  const after = a.slice(endA, Math.min(a.length, endA + context)).map((l) => ` ${l}`);
  const header = `@@ -${Math.max(1, start - context + 1)} +${Math.max(1, start - context + 1)} @@`;
  return [header, ...before, ...ops, ...after].join("\n");
}

/** 最長共通部分列で、残す行・消す行・足す行を並べる */
function lcsOps(a: string[], b: string[]): string[] {
  const n = a.length;
  const m = b.length;
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    const row = dp[i] as Uint32Array;
    const next = dp[i + 1] as Uint32Array;
    for (let j = m - 1; j >= 0; j--) row[j] = a[i] === b[j] ? (next[j + 1] as number) + 1 : Math.max(next[j] as number, row[j + 1] as number);
  }
  const ops: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push(` ${a[i]}`);
      i++;
      j++;
    } else if ((dp[i + 1] as Uint32Array)[j]! >= (dp[i] as Uint32Array)[j + 1]!) {
      ops.push(`-${a[i]}`);
      i++;
    } else {
      ops.push(`+${b[j]}`);
      j++;
    }
  }
  while (i < n) ops.push(`-${a[i++]}`);
  while (j < m) ops.push(`+${b[j++]}`);
  return ops;
}

/** AI に渡す形にする。追加された文書は全体が差分になる */
export function renderChanges(changes: (DocChange & { patch: string })[]): string {
  return [...changes]
    .sort((x, y) => x.path.localeCompare(y.path))
    .map((c) => {
      const title =
        c.status === "renamed" ? `=== ${c.previousPath} → ${c.path}（名前の変更） ===` : `=== ${c.path}（${{ added: "追加", modified: "変更", removed: "削除", renamed: "" }[c.status]}） ===`;
      return `${title}\n${c.patch}`;
    })
    .join("\n\n");
}
