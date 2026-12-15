/**
 * 行数を数えるときの規則（ADR 0010 §1）。PR の行数（API）と、リポジトリ全体の行数（CLI）で同じ規則を使う。
 * - ロックファイル・自動で作られたファイル・ベンダーのファイル・ビルド結果・画像などは数えない（数字が大きく膨らむため）
 * - 言語は拡張子から決める（行数から FP への換算表が言語ごとに違うため）
 * - テストのコードは、ファイル名・フォルダ名から見分けて別に数える（AI はテストを多く書くので、FP の係数を本体だけでも出せるように。ADR 0029）
 * パスは判定に使うだけで、保存も送信もしない。
 */

/** 規則の版。数え方を変えたら上げる */
export const LINES_RULES_VERSION = "2026-10-14.1"; // テストを分けて数える。リポジトリの一番上から数える（ADR 0029）

const EXCLUDED_NAMES = new Set([
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  "bun.lockb",
  "bun.lock",
  "composer.lock",
  "gemfile.lock",
  "cargo.lock",
  "poetry.lock",
  "pipfile.lock",
  "uv.lock",
  "go.sum",
  "packages.lock.json",
  "podfile.lock",
  "pubspec.lock",
  "mix.lock",
  "flake.lock",
  "gradle.lockfile",
]);

const EXCLUDED_DIRS =
  /(^|\/)(node_modules|vendor|third_party|bower_components|dist|build|out|target|coverage|\.next|\.nuxt|\.svelte-kit|\.output|\.turbo|\.cache|\.venv|venv|__pycache__|\.gradle|Pods|DerivedData|\.wrangler|generated|__generated__|gen)(\/|$)/i;

const EXCLUDED_PATTERNS: RegExp[] = [
  /\.min\.(js|css)$/i,
  /\.map$/i,
  /\.snap$/i,
  /(^|\/)__snapshots__\//i,
  /\.(pb|pb2)\.(go|py)$/i,
  /_pb2(_grpc)?\.py$/i,
  /\.generated\.\w+$/i,
  /\.g\.dart$/i,
  /\.freezed\.dart$/i,
  /(^|\/)worker-configuration\.d\.ts$/i,
  /\.d\.ts$/i,
];

/** 数えない拡張子（画像・動画・フォント・アーカイブ・バイナリ・データ） */
const BINARY_EXT = new Set(
  "png jpg jpeg gif webp avif ico bmp tiff svg psd ai mp4 mov webm mp3 wav ogg woff woff2 ttf otf eot zip gz tgz bz2 xz 7z rar jar war pdf exe dll so dylib a o class wasm bin dat db sqlite sqlite3 parquet lockb".split(" "),
);

const LANG_BY_EXT: Record<string, string> = {
  ts: "typescript", tsx: "typescript", mts: "typescript", cts: "typescript",
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript",
  py: "python", rb: "ruby", go: "go", rs: "rust", java: "java", kt: "kotlin", kts: "kotlin", scala: "scala",
  swift: "swift", m: "objective-c", mm: "objective-c", c: "c", h: "c", cc: "cpp", cpp: "cpp", cxx: "cpp", hpp: "cpp",
  cs: "csharp", fs: "fsharp", php: "php", dart: "dart", ex: "elixir", exs: "elixir", erl: "erlang", clj: "clojure",
  hs: "haskell", lua: "lua", r: "r", jl: "julia", pl: "perl", sh: "shell", bash: "shell", zsh: "shell", ps1: "powershell",
  sql: "sql", vue: "vue", svelte: "svelte", astro: "astro",
  html: "html", htm: "html", css: "css", scss: "css", sass: "css", less: "css",
  md: "markdown", mdx: "markdown", rst: "text", txt: "text", adoc: "text",
  json: "data", yaml: "data", yml: "data", toml: "data", xml: "data", csv: "data", ini: "data", env: "data",
  tf: "terraform", hcl: "terraform", proto: "protobuf", graphql: "graphql", gql: "graphql",
};

const SPECIAL_NAMES: Record<string, string> = { dockerfile: "dockerfile", makefile: "make", rakefile: "ruby", gemfile: "ruby" };

const TEST_DIRS = /(^|\/)(tests?|__tests__|__mocks__|specs?|e2e|cypress|playwright|testdata|fixtures)(\/|$)/i;
const TEST_FILES: RegExp[] = [
  /\.(test|spec|e2e|cy)\.\w+$/i, // foo.test.ts、foo.spec.js
  /_(test|spec)\.\w+$/i, // foo_test.go、foo_spec.rb
  /(^|\/)test_[^/]+\.py$/i, // test_foo.py
  /(^|\/)[^/]+Tests?\.(java|kt|kts|scala|cs|swift|php)$/, // FooTest.java、FooTests.swift
];

/** テストのコードか（ファイル名・フォルダ名だけで判定する） */
export function isTestFile(path: string): boolean {
  return TEST_DIRS.test(path) || TEST_FILES.some((re) => re.test(path));
}

/** コードではない言語（文書・設定・データ・不明）。FP の係数には数えない（ADR 0029） */
export const NON_CODE_LANGUAGES: ReadonlySet<string> = new Set(["markdown", "text", "data", "other"]);

/** 数えないファイルか */
export function isExcludedFile(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  if (EXCLUDED_NAMES.has(name)) return true;
  if (EXCLUDED_DIRS.test(path)) return true;
  if (EXCLUDED_PATTERNS.some((re) => re.test(path))) return true;
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
  return BINARY_EXT.has(ext);
}

/** 拡張子から言語を決める。わからなければ other */
export function languageOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const special = SPECIAL_NAMES[name];
  if (special !== undefined) return special;
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
  return LANG_BY_EXT[ext] ?? "other";
}

export interface LangLines {
  language: string;
  additions: number;
  deletions: number;
  files: number;
}

/** 変更ファイルの一覧から、除外したうえで言語ごとの追加・削除行数を出す（PR の行数） */
export function langLinesOf(files: { filename: string; additions: number; deletions: number }[]): LangLines[] {
  const by = new Map<string, LangLines>();
  for (const f of files) {
    if (isExcludedFile(f.filename)) continue;
    const lang = languageOf(f.filename);
    const row = by.get(lang) ?? { language: lang, additions: 0, deletions: 0, files: 0 };
    row.additions += f.additions;
    row.deletions += f.deletions;
    row.files += 1;
    by.set(lang, row);
  }
  return [...by.values()].sort((a, b) => a.language.localeCompare(b.language));
}
