/**
 * CLI の自動更新（ADR 0033）。
 * - 送信の切り離したプロセスから、1日1回まで npm の最新版を確かめる。hooks の本体（bin/deploycast.mjs）として動いているときだけ
 * - npm の integrity（sha512）と、DeployCast の署名（ed25519。公開鍵はここに埋め込む）の両方が正しいときだけ入れ替える
 * - 入れ替える前に、新しい本体を試しに動かし、版を正しく答えるかを確かめる（起動しない版を配って、更新の仕組みごと止まるのを防ぐ）
 * - 前の本体は .bak に残し、名前の付け替えで入れ替える。新しい版が初めて動いたら、hooks と MCP サーバーの登録を当て直す
 * - deploycast auto-update off で止められる
 */
import { spawnSync } from "node:child_process";
import { createHash, createPublicKey, verify } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { writeFileAtomic } from "./fs-util.ts";
import type { Paths } from "./paths.ts";
import { CLI_VERSION, compareVersions } from "./version.ts";

/**
 * 署名を確かめる公開鍵（scripts/keygen.mjs で作ったもの。2026-11-05）。null のあいだは自動更新しない。
 * 秘密鍵は運営者の PC にだけある
 */
export const RELEASE_PUBLIC_KEY: string | null = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAKthN7sMmd0tD2NiKuqyZ+NoLg3wTAFuX6vQWgRbzeQY=
-----END PUBLIC KEY-----
`;

const REGISTRY_LATEST = "https://registry.npmjs.org/deploycast/latest";
const TARBALL_PREFIX = "https://registry.npmjs.org/deploycast/-/";
const CHECK_INTERVAL_MS = 24 * 3600 * 1000;
const MAX_TARBALL_BYTES = 10 * 1024 * 1024;
const BIN_ENTRY = "package/dist/deploycast.mjs";
const SIG_ENTRY = "package/dist/deploycast.mjs.sig";

export interface UpdateState {
  /** 最後に npm を確かめた時刻 */
  checkedAt?: string;
  /** hooks と MCP サーバーの登録を当て直した版 */
  appliedVersion?: string;
  /** 最後に入れ替えた記録 */
  lastUpdate?: { from: string; to: string; at: string };
  /** 最後に入れ替えなかった理由（確かめに失敗したなど） */
  lastSkip?: string;
}

export function updateStateFile(paths: Paths): string {
  return join(paths.root, "update.json");
}

export function readUpdateState(paths: Paths): UpdateState {
  try {
    return JSON.parse(readFileSync(updateStateFile(paths), "utf8")) as UpdateState;
  } catch {
    return {};
  }
}

export function writeUpdateState(paths: Paths, state: UpdateState): void {
  writeFileAtomic(updateStateFile(paths), `${JSON.stringify(state, null, 2)}\n`);
}

export interface UpdateDeps {
  paths: Paths;
  /** 今動いている本体のパス（bin/deploycast.mjs のときだけ更新する） */
  selfPath: string;
  fetch?: typeof fetch;
  now?: Date;
  /** テスト用。省略すると埋め込んだ版と公開鍵 */
  currentVersion?: string;
  publicKey?: string | null;
  timeoutMs?: number;
  /** 新しい本体を試しに動かす（テスト用に差し替えられる）。版を正しく答えたら true */
  selfTest?: (file: string, version: string) => boolean;
}

/** 新しい本体を `node 本体 version` で動かし、版を正しく答えるか */
export function runSelfTest(file: string, version: string): boolean {
  const r = spawnSync(process.execPath, [file, "version"], { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] });
  return r.status === 0 && r.stdout.trim() === version;
}

export type UpdateResult =
  | { kind: "skipped"; reason: "disabled" | "not_installed" | "no_key" | "checked_recently" }
  | { kind: "up_to_date"; version: string }
  | { kind: "rejected"; reason: string }
  | { kind: "updated"; from: string; to: string }
  | { kind: "failed"; reason: string };

/** npm の最新版を確かめ、署名が正しければ入れ替える。失敗しても投げない */
export async function maybeAutoUpdate(deps: UpdateDeps, enabled: boolean): Promise<UpdateResult> {
  const { paths } = deps;
  const now = deps.now ?? new Date();
  const current = deps.currentVersion ?? CLI_VERSION;
  const publicKey = deps.publicKey === undefined ? RELEASE_PUBLIC_KEY : deps.publicKey;
  if (!enabled) return { kind: "skipped", reason: "disabled" };
  if (!isInstalledBinary(deps.selfPath, paths.binFile)) return { kind: "skipped", reason: "not_installed" };
  if (publicKey === null) return { kind: "skipped", reason: "no_key" };
  const state = readUpdateState(paths);
  if (state.checkedAt !== undefined && now.getTime() - Date.parse(state.checkedAt) < CHECK_INTERVAL_MS) return { kind: "skipped", reason: "checked_recently" };
  // 失敗しても1日待つ（npm に負荷をかけない）
  writeUpdateState(paths, { ...state, checkedAt: now.toISOString() });

  const result = await check(deps, current, publicKey);
  if (result.kind === "rejected" || result.kind === "failed") writeUpdateState(paths, { ...readUpdateState(paths), lastSkip: `${now.toISOString()} ${result.reason}` });
  if (result.kind === "updated") writeUpdateState(paths, { ...readUpdateState(paths), lastUpdate: { from: result.from, to: result.to, at: now.toISOString() } });
  return result;
}

async function check(deps: UpdateDeps, current: string, publicKey: string): Promise<UpdateResult> {
  const doFetch = deps.fetch ?? fetch;
  const timeout = () => AbortSignal.timeout(deps.timeoutMs ?? 15_000);
  let meta: { version?: unknown; dist?: { tarball?: unknown; integrity?: unknown } };
  try {
    const res = await doFetch(REGISTRY_LATEST, { signal: timeout() });
    if (!res.ok) return { kind: "failed", reason: `registry ${res.status}` };
    meta = (await res.json()) as typeof meta;
  } catch {
    return { kind: "failed", reason: "registry unreachable" };
  }
  const version = typeof meta.version === "string" ? meta.version : null;
  const tarball = typeof meta.dist?.tarball === "string" ? meta.dist.tarball : null;
  const integrity = typeof meta.dist?.integrity === "string" ? meta.dist.integrity : null;
  if (version === null || tarball === null || integrity === null) return { kind: "rejected", reason: "registry answer incomplete" };
  if (compareVersions(version, current) <= 0) return { kind: "up_to_date", version: current };
  if (!tarball.startsWith(TARBALL_PREFIX)) return { kind: "rejected", reason: "tarball not on registry.npmjs.org" };
  if (!integrity.startsWith("sha512-")) return { kind: "rejected", reason: "integrity is not sha512" };

  let tgz: Buffer;
  try {
    const res = await doFetch(tarball, { signal: timeout() });
    if (!res.ok) return { kind: "failed", reason: `tarball ${res.status}` };
    tgz = Buffer.from(await res.arrayBuffer());
  } catch {
    return { kind: "failed", reason: "tarball unreachable" };
  }
  if (tgz.length > MAX_TARBALL_BYTES) return { kind: "rejected", reason: "tarball too large" };
  // 1. npm の integrity
  if (`sha512-${createHash("sha512").update(tgz).digest("base64")}` !== integrity) return { kind: "rejected", reason: "integrity mismatch" };

  let files: Map<string, Buffer>;
  try {
    files = readTar(gunzipSync(tgz, { maxOutputLength: 4 * MAX_TARBALL_BYTES }));
  } catch {
    return { kind: "rejected", reason: "tarball unreadable" };
  }
  const bin = files.get(BIN_ENTRY);
  const sigRaw = files.get(SIG_ENTRY);
  if (bin === undefined || sigRaw === undefined) return { kind: "rejected", reason: "binary or signature missing" };
  // 2. DeployCast の署名（版と本体の sha256 に対して）
  if (!verifyRelease(bin, sigRaw.toString("utf8"), version, publicKey)) return { kind: "rejected", reason: "signature invalid" };

  let installed: boolean;
  try {
    installed = install(deps.paths.binFile, bin, version, deps.selfTest ?? runSelfTest);
  } catch {
    return { kind: "failed", reason: "could not replace the binary" };
  }
  if (!installed) return { kind: "rejected", reason: "new version did not start" };
  return { kind: "updated", from: current, to: version };
}

/** 今動いている本体が、hooks から呼ばれる bin/deploycast.mjs か（npx で一時的に動かしたときは更新しない） */
export function isInstalledBinary(selfPath: string | undefined, binFile: string): boolean {
  if (selfPath === undefined) return false;
  if (selfPath === binFile) return true;
  try {
    return realpathSync(selfPath) === realpathSync(binFile);
  } catch {
    return false;
  }
}

/** 署名ファイル（{ version, sha256, signature }）が、この版のこの本体に対して、公開鍵で正しいか */
export function verifyRelease(bin: Buffer, sigJson: string, version: string, publicKeyPem: string): boolean {
  try {
    const sig = JSON.parse(sigJson) as { version?: unknown; sha256?: unknown; signature?: unknown };
    const sha256 = createHash("sha256").update(bin).digest("hex");
    if (sig.version !== version || sig.sha256 !== sha256 || typeof sig.signature !== "string") return false;
    return verify(null, Buffer.from(`deploycast-cli\n${version}\n${sha256}`), createPublicKey(publicKeyPem), Buffer.from(sig.signature, "base64"));
  } catch {
    return false;
  }
}

/**
 * 新しい本体を一時ファイルに書いて試しに動かし、動いたら前の本体を .bak に残して、名前の付け替えで入れ替える
 * （途中で止まっても、本体が半分だけ書かれた状態にならない）。動かなければ入れ替えずに false
 */
function install(binFile: string, bin: Buffer, version: string, selfTest: (file: string, version: string) => boolean): boolean {
  // 拡張子を .mjs にしないと、node が ES モジュールとして読まない
  const tmp = `${binFile}.${process.pid}.new.mjs`;
  writeFileSync(tmp, bin, { mode: 0o755 });
  try {
    if (!selfTest(tmp, version)) {
      rmSync(tmp, { force: true });
      return false;
    }
    if (existsSync(binFile)) copyFileSync(binFile, `${binFile}.bak`);
    renameSync(tmp, binFile);
    return true;
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** tar（ustar）から、通常のファイルだけを取り出す */
export function readTar(tar: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let off = 0;
  while (off + 512 <= tar.length) {
    const header = tar.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const str = (start: number, len: number) => {
      const s = header.subarray(start, start + len);
      const end = s.indexOf(0);
      return s.subarray(0, end === -1 ? len : end).toString("utf8");
    };
    const name = str(0, 100);
    const size = Number.parseInt(str(124, 12).trim() || "0", 8);
    const type = str(156, 1);
    const prefix = str(257, 6).startsWith("ustar") ? str(345, 155) : "";
    if (!Number.isFinite(size) || size < 0) throw new Error("bad tar header");
    const body = tar.subarray(off + 512, off + 512 + size);
    if (type === "0" || type === "") out.set(prefix === "" ? name : `${prefix}/${name}`, Buffer.from(body));
    off += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}
