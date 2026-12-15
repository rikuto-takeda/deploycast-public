/**
 * ルールによる分類（要件定義書 §4.1.4、ADR 0003）。
 * 判定に使ったラベル・ファイルパス・PRタイトルは、判定後に捨てる。返すのは分類結果だけ。
 */

export const TAXONOMY_VERSION = "2026-10-06.1";

export const TASK_TYPES = ["bug", "feature", "refactor", "docs", "test", "chore", "other"] as const;
export type TaskType = (typeof TASK_TYPES)[number];

export const SIZES = ["S", "M", "L"] as const;
export type Size = (typeof SIZES)[number];

/** 分野。一覧を変えるときは TAXONOMY_VERSION を上げる */
export const DOMAINS = [
  "auth", // 認証・権限
  "payment", // 決済・課金
  "ui", // UI・画面
  "api", // API・バックエンド
  "database", // データベース・データ移行
  "infra", // インフラ・CI/CD
  "integration", // 外部サービス連携
  "performance", // パフォーマンス
  "security", // セキュリティ
  "test", // テスト
  "docs", // ドキュメント
  "other", // その他
] as const;
export type Domain = (typeof DOMAINS)[number];

/** 判定できなかった場合。「その他」とは区別する */
export const UNCLASSIFIED = "unclassified";

const TYPE_LABELS: Record<string, TaskType> = {
  bug: "bug",
  fix: "bug",
  defect: "bug",
  feature: "feature",
  enhancement: "feature",
  "new feature": "feature",
  refactor: "refactor",
  refactoring: "refactor",
  documentation: "docs",
  docs: "docs",
  test: "test",
  tests: "test",
  testing: "test",
  chore: "chore",
  dependencies: "chore",
  maintenance: "chore",
};

const CONVENTIONAL_TYPES: Record<string, TaskType> = {
  fix: "bug",
  feat: "feature",
  refactor: "refactor",
  perf: "refactor",
  docs: "docs",
  test: "test",
  chore: "chore",
  build: "chore",
  ci: "chore",
  style: "chore",
};

/** `type: bug` や `kind/bug` のような接頭辞付きラベルにも対応する */
function labelKey(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/^(?:type|kind|t)[:/]\s*/, "");
}

/**
 * 種別の判定。ラベルを優先し、なければ Conventional Commits の接頭辞（`feat(api): ...`）から決める。
 * どちらからも決まらなければ null（呼び出し側で「未判定」として扱う）。
 */
export function classifyTaskType(input: { labels: readonly string[]; title?: string }): TaskType | null {
  for (const label of input.labels) {
    const t = TYPE_LABELS[labelKey(label)];
    if (t !== undefined) return t;
  }
  if (input.title !== undefined) {
    const m = /^(\w+)(?:\([^)]*\))?!?:/.exec(input.title.trim());
    const t = m?.[1] !== undefined ? CONVENTIONAL_TYPES[m[1].toLowerCase()] : undefined;
    if (t !== undefined) return t;
  }
  return null;
}

export const SIZE_THRESHOLDS = {
  S: { maxLines: 50, maxFiles: 3 },
  M: { maxLines: 400, maxFiles: 15 },
} as const;

/** 規模の判定。変更行数（追加＋削除）と変更ファイル数のうち、大きい方の区分にする */
export function classifySize(input: { additions: number; deletions: number; changedFiles: number }): Size {
  const lines = input.additions + input.deletions;
  if (lines <= SIZE_THRESHOLDS.S.maxLines && input.changedFiles <= SIZE_THRESHOLDS.S.maxFiles) return "S";
  if (lines <= SIZE_THRESHOLDS.M.maxLines && input.changedFiles <= SIZE_THRESHOLDS.M.maxFiles) return "M";
  return "L";
}

const PLANNED_SIZES: Record<string, Size> = { xs: "S", s: "S", small: "S", m: "M", medium: "M", l: "L", large: "L", xl: "L", xxl: "L" };

/**
 * 着手前にわかる規模。ラベル（`size/M`、`size: L`、`S` など）から取る。なければ null。
 * PR の差分量から決まる classifySize とは別物（あちらは終わってからわかる規模）
 */
export function plannedSizeFromLabels(labels: readonly string[]): Size | null {
  for (const label of labels) {
    const m = /^(?:size|sz)\s*[:/=-]?\s*([a-z]+)$/i.exec(label.trim()) ?? /^(xs|s|m|l|xl|xxl)$/i.exec(label.trim());
    const size = m?.[1] !== undefined ? PLANNED_SIZES[m[1].toLowerCase()] : undefined;
    if (size !== undefined) return size;
  }
  return null;
}

/** ストーリーポイント。ラベル（`sp:3`、`points/5`、`story points: 8`、`estimate: 2` など）から取る。なければ null */
export function storyPointsFromLabels(labels: readonly string[]): number | null {
  for (const label of labels) {
    const m = /^(?:sp|story\s*points?|points?|pts|estimate)\s*[:/=-]?\s*(\d+(?:\.\d+)?)$/i.exec(label.trim());
    if (m?.[1] !== undefined) {
      const v = Number(m[1]);
      if (Number.isFinite(v) && v >= 0 && v <= 1000) return v;
    }
  }
  return null;
}

const DOMAIN_LABELS: Record<string, Domain> = {
  auth: "auth",
  authentication: "auth",
  authorization: "auth",
  login: "auth",
  payment: "payment",
  payments: "payment",
  billing: "payment",
  ui: "ui",
  frontend: "ui",
  design: "ui",
  api: "api",
  backend: "api",
  database: "database",
  db: "database",
  migration: "database",
  infra: "infra",
  infrastructure: "infra",
  ci: "infra",
  devops: "infra",
  integration: "integration",
  performance: "performance",
  perf: "performance",
  security: "security",
  test: "test",
  tests: "test",
  documentation: "docs",
  docs: "docs",
};

/** ファイルパスから分野を推定するルール。上から順に評価し、最初に当たったものを1票とする */
const PATH_RULES: readonly (readonly [RegExp, Domain])[] = [
  [/(?:^|\/)(?:test|tests|__tests__|spec|e2e)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|_test\.(?:go|py)$/i, "test"],
  [/(?:^|\/)docs?\/|\.(?:md|mdx|rst)$/i, "docs"],
  [/(?:^|\/)\.github\/workflows\/|(?:^|\/)(?:dockerfile|docker-compose[^/]*|wrangler\.(?:toml|jsonc?))$|\.tf$|(?:^|\/)(?:terraform|k8s|helm|infra|deploy)\//i, "infra"],
  [/auth|login|logout|signin|signup|session|oauth|permission|rbac|acl|password/i, "auth"],
  [/payment|billing|stripe|invoice|checkout|subscription|pricing/i, "payment"],
  [/(?:^|\/)(?:migrations?|db|database|schema|prisma|drizzle)\/|\.sql$|schema\.prisma$/i, "database"],
  [/(?:^|\/)(?:integrations?|webhooks?|connectors?)\/|slack|sendgrid|twilio|salesforce/i, "integration"],
  [/(?:^|\/)(?:components?|pages|views|screens|layouts?|styles?|ui)\/|\.(?:css|scss|sass|less|vue|svelte)$/i, "ui"],
  [/(?:^|\/)(?:api|routes?|controllers?|handlers?|server|services?)\//i, "api"],
];

export interface DomainResult {
  domain: Domain | typeof UNCLASSIFIED;
  taxonomyVersion: string;
}

/**
 * 分野の判定。ラベルが当たればそれを使う。なければ変更ファイルのパスで多数決をとる。
 * どちらも当たらなければ「未判定」。
 */
export function classifyDomain(input: { labels: readonly string[]; filePaths: readonly string[] }): DomainResult {
  for (const label of input.labels) {
    const d = DOMAIN_LABELS[labelKey(label)];
    if (d !== undefined) return { domain: d, taxonomyVersion: TAXONOMY_VERSION };
  }

  // テストとドキュメントはどんな変更にも付いてくるので、それ以外の票がないときだけ使う
  const primary = new Map<Domain, number>();
  const secondary = new Map<Domain, number>();
  for (const path of input.filePaths) {
    const hit = PATH_RULES.find(([re]) => re.test(path));
    if (hit === undefined) continue;
    const bucket = hit[1] === "test" || hit[1] === "docs" ? secondary : primary;
    bucket.set(hit[1], (bucket.get(hit[1]) ?? 0) + 1);
  }
  const best = topVoted(primary) ?? topVoted(secondary);
  return { domain: best ?? UNCLASSIFIED, taxonomyVersion: TAXONOMY_VERSION };
}

/** 最多票の分野。同数ならルールの並び順で先のもの */
function topVoted(votes: ReadonlyMap<Domain, number>): Domain | null {
  let best: Domain | null = null;
  let bestVotes = 0;
  for (const [, domain] of PATH_RULES) {
    const count = votes.get(domain) ?? 0;
    if (count > bestVotes) {
      best = domain;
      bestVotes = count;
    }
  }
  return best;
}
