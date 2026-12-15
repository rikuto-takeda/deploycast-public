/**
 * 見積もりに読ませる文書（要件定義書・仕様書など）を、AI を使わずにコードで探す（ADR 0011 §1）。
 *
 * 1. パスだけで候補を絞る（リポジトリのツリーを1回取るだけ。中身はまだ読まない）
 * 2. 候補の上位だけ中身を取り、見出しや言葉から「これから作るものが書いてあるか」を点数にする
 * 3. 点数の高い順に、読ませる量の上限まで選ぶ。基準に届く文書がなければ AI は呼ばない
 */

/** 規則の版。点数の付け方を変えたら上げる */
export const DISCOVER_RULES_VERSION = "2026-11-18.1";

const TEXT_EXT = /\.(md|mdx|markdown|txt|rst|adoc)$/i;
/** 見積もりに関係しない場所 */
const SKIP_DIR = /(^|\/)(node_modules|vendor|third_party|dist|build|out|coverage|\.next|\.git|\.venv|venv|__pycache__|target|fixtures?|__snapshots__|testdata|examples?)(\/|$)/i;
/** 作るものの説明ではない定型の文書 */
const SKIP_NAME = /(^|\/)(changelog|changes|history|license|licence|copying|code_of_conduct|contributing|security|codeowners|authors|notice|funding|pull_request_template|issue_template)[^/]*$/i;

/** パスの中の言葉と点数 */
const PATH_WORDS: [RegExp, number][] = [
  [/要件|要求|requirement|prd\b|product[-_ ]?requirement/i, 60],
  // spec は前後が英字でなければ数える（aimatch_spec_pack・spec-docs も仕様。special・inspect は数えない）
  [/仕様|(?<![a-z])spec(ification)?s?(?![a-z])/i, 45],
  [/企画|構想|proposal|concept|overview|概要/i, 30],
  [/機能|feature|user[-_ ]?stor|ユーザーストーリー|usecase|use[-_ ]?case|ユースケース/i, 30],
  [/設計|design|architecture|アーキテクチャ/i, 20],
  [/roadmap|ロードマップ|plan|計画|backlog|todo/i, 15],
  [/handoff|context|背景/i, 10],
];
/** 下げる言葉（決まったことの記録・手順書・API の自動生成など） */
const PATH_PENALTY: [RegExp, number][] = [
  [/(^|\/)(decisions?|adr)(\/|$)|\/\d{4}-[^/]*\.md$/i, -25],
  [/(^|\/)(api[-_ ]?reference|reference|generated|typedoc|javadoc)(\/|$)/i, -40],
  [/(^|\/)(\.github|\.claude|\.cursor)(\/|$)/i, -30],
  [/(^|\/)(test|tests|spec\/fixtures)(\/|$)/i, -30],
  [/claude\.md$|agents\.md$/i, -20],
];

export interface TreeEntry {
  path: string;
  size: number;
}

export interface PathCandidate extends TreeEntry {
  pathScore: number;
}

/** パスと大きさだけで点数を付ける。対象外は null */
export function scorePath(e: TreeEntry): number | null {
  if (!TEXT_EXT.test(e.path) || SKIP_DIR.test(e.path) || SKIP_NAME.test(e.path)) return null;
  // 短すぎるもの（見出しだけ）と、中身を API で取れないほど大きいもの（1MB 超）は読まない
  if (e.size < 200 || e.size > 1_000_000) return null;
  let s = 0;
  for (const [re, pts] of PATH_WORDS) if (re.test(e.path)) s += pts;
  for (const [re, pts] of PATH_PENALTY) if (re.test(e.path)) s += pts;
  const depth = e.path.split("/").length - 1;
  if (/^readme\.(md|mdx|markdown|txt|rst)$/i.test(e.path)) s += 25; // ルートの README は概要が書いてあることが多い
  else if (/(^|\/)readme\.[^/]+$/i.test(e.path)) s += 5;
  if (/^(docs?|documents?|spec|specs|requirements?|design)\//i.test(e.path)) s += 15;
  s -= Math.max(0, depth - 2) * 3; // 深いところほど個別の補足
  return s;
}

/** ツリーから、中身を取って調べる候補を選ぶ（点数順、最大 limit 件） */
export function pathCandidates(tree: TreeEntry[], limit = 30): PathCandidate[] {
  return tree
    .map((e) => ({ ...e, pathScore: scorePath(e) }))
    .filter((c): c is PathCandidate => c.pathScore !== null && c.pathScore > 0)
    .sort((a, b) => b.pathScore - a.pathScore || a.path.localeCompare(b.path))
    .slice(0, limit);
}

/** 中身の言葉と点数（見出しに出てくると強く数える） */
const CONTENT_WORDS: RegExp[] = [
  /要件|要求|requirement/i,
  /機能|feature/i,
  /画面|ui\b|ページ|screen|page/i,
  /ユーザー|利用者|user/i,
  /受け入れ|acceptance|完了条件|definition of done/i,
  /ユーザーストーリー|user stor|ユースケース|use case/i,
  /データ|テーブル|エンティティ|entity|schema|db\b|database/i,
  /api|エンドポイント|endpoint/i,
  /非機能|性能|performance|セキュリティ|security/i,
  /スコープ|scope|mvp|対象外|non-goal/i,
];

export interface ContentScore {
  score: number;
  headings: number;
  listItems: number;
}

export function scoreContent(text: string): ContentScore {
  const lines = text.split(/\r?\n/);
  const headings = lines.filter((l) => /^#{1,6}\s/.test(l));
  const listItems = lines.filter((l) => /^\s*([-*+]|\d+[.)])\s+/.test(l)).length;
  const tableRows = lines.filter((l) => /^\s*\|.*\|\s*$/.test(l)).length;
  let score = 0;
  for (const re of CONTENT_WORDS) {
    if (headings.some((h) => re.test(h))) score += 8;
    else if (re.test(text)) score += 2;
  }
  // 箇条書き・表・見出しが多いほど、作るものを並べた文書らしい（上限つき）
  score += Math.min(20, Math.floor(listItems / 5)) + Math.min(10, Math.floor(tableRows / 5)) + Math.min(10, headings.length);
  // コードばかりの文書（README のインストール手順など）は下げる
  const fenced = (text.match(/```/g) ?? []).length / 2;
  if (fenced > 0 && fenced * 15 > lines.length / 2) score -= 15;
  return { score, headings: headings.length, listItems };
}

/** 文字数からトークン数のおおよそを出す（日本語は1文字1トークン前後、英語は4文字で1トークン前後） */
export function approxTokens(text: string): number {
  const nonAscii = (text.match(/[^\x00-\x7f]/g) ?? []).length;
  return Math.ceil(nonAscii + (text.length - nonAscii) / 4);
}

export interface ScoredDoc {
  path: string;
  text: string;
  pathScore: number;
  contentScore: number;
  tokens: number;
}

export interface Selection {
  docs: ScoredDoc[];
  tokens: number;
  /** 基準に届く文書がない（AI を呼ばない） */
  empty: boolean;
}

/** 合計点がこれ未満の文書は読ませない */
export const MIN_TOTAL_SCORE = 50;
/** 1回の見積もりで読ませる量の上限（長い入力の割増が付く 27万2千トークンより十分小さくする） */
export const MAX_DOC_TOKENS = 150_000;

/**
 * 1つの文書が、最初の WBS を作るときと同じ基準で「要件定義らしい」か（パスで候補になり、パスと中身の合計点が基準に届く）。
 * 差分の読み込みで、新しく追加された文書を拾うのに使う
 */
export function isRequirementsDoc(path: string, text: string): boolean {
  const pathScore = scorePath({ path, size: new TextEncoder().encode(text).length });
  return pathScore !== null && pathScore > 0 && pathScore + scoreContent(text).score >= MIN_TOTAL_SCORE;
}

/** 点数の高い順に、上限まで選ぶ。入りきらない文書は飛ばして次を見る */
export function selectDocs(docs: { path: string; text: string; pathScore: number }[], maxTokens = MAX_DOC_TOKENS): Selection {
  const scored: ScoredDoc[] = docs
    .map((d) => ({ ...d, contentScore: scoreContent(d.text).score, tokens: approxTokens(d.text) }))
    .filter((d) => d.pathScore + d.contentScore >= MIN_TOTAL_SCORE)
    .sort((a, b) => b.pathScore + b.contentScore - (a.pathScore + a.contentScore) || a.path.localeCompare(b.path));
  const picked: ScoredDoc[] = [];
  let tokens = 0;
  for (const d of scored) {
    if (tokens + d.tokens > maxTokens) continue;
    picked.push(d);
    tokens += d.tokens;
  }
  return { docs: picked, tokens, empty: picked.length === 0 };
}

/** 選んだ文書の組の指紋。同じなら作り直さない（パスと中身のハッシュ） */
export async function selectionFingerprint(docs: { path: string; text: string }[]): Promise<string> {
  const sorted = [...docs].sort((a, b) => a.path.localeCompare(b.path));
  const data = new TextEncoder().encode(sorted.map((d) => `${d.path}\u0000${d.text}`).join("\u0001"));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return [...hash].map((b) => b.toString(16).padStart(2, "0")).join("");
}
