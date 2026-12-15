/**
 * `npx deploycast init`：このPCを DeployCast に接続する（要件定義書 §4.6）。
 * 1. ブラウザで承認ページを開く（確認コードを画面とターミナルに表示）
 * 2. 承認されたら、送信専用キーとリポジトリ照合用の鍵を受け取って保存する
 * 3. CLI 本体を固定の場所に置き、Claude Code（と Codex）の hooks を設定する。Antigravity にはプラグインとして hooks と MCP サーバーを置く（ADR 0037）
 * 4. DeployCast の MCP サーバーを登録する（機能の申告に要る。ADR 0019）。各エージェントの CLI の mcp add を使い、設定ファイルは直接書き換えない
 * ユーザーがすることは、この init をブラウザで承認することだけにする
 */
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { PLUGIN_MANIFEST, pluginHooks, pluginMcpConfig } from "./antigravity.ts";
import { writeFileAtomic } from "./fs-util.ts";
import { hookCommand } from "./settings.ts";
import { z } from "zod";
import { readCredentials, writeCredentials } from "./credentials.ts";
import { importLegacyHome } from "./legacy.ts";
import type { Paths } from "./paths.ts";
import { addHooks, readSettings, removeHooks, writeSettings } from "./settings.ts";
import { readUpdateState, writeUpdateState } from "./update.ts";
import { CLI_VERSION } from "./version.ts";

const authorizeResponse = z.object({
  deviceCode: z.string().min(1),
  userCode: z.string().min(1),
  verificationUri: z.url(),
  interval: z.number().int().min(1).max(60),
  expiresIn: z.number().int().min(1),
});

const tokenResponse = z.object({ apiKey: z.string().min(1), repoKey: z.string().min(1), readKey: z.string().min(1).optional() });

export interface InitDeps {
  paths: Paths;
  apiUrl: string;
  /** 今実行している CLI 本体のパス（hooks から呼ぶためにコピーする） */
  selfPath: string;
  fetch?: typeof fetch;
  openBrowser?: (url: string) => void;
  print?: (line: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
  /** コマンドを実行して、成功したかを返す（MCP の登録に使う。テストでは差し替える） */
  runCommand?: RunCommand;
  /** すでに接続していても、ブラウザでの承認からやり直す（deploycast init --reconnect） */
  reconnect?: boolean;
  /** Antigravity の hooks と MCP サーバーを動かす node（既定は今動いている node。Antigravity のアプリは PATH を引き継がないことがある） */
  nodePath?: string;
}

/** Antigravity のプラグインのファイル（フォルダの中の名前 → 中身） */
export function antigravityPluginFiles(binFile: string, nodePath: string): Record<string, string> {
  const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
  return {
    "plugin.json": json(PLUGIN_MANIFEST),
    "hooks.json": json(pluginHooks((event) => hookCommand(binFile, event, "antigravity", undefined, nodePath))),
    "mcp_config.json": json(pluginMcpConfig(nodePath, binFile)),
  };
}

/** プラグインを置く（変わったファイルだけ書く）。何か書いたら true */
export function installAntigravityPlugin(paths: Paths, nodePath: string): boolean {
  let changed = false;
  for (const [name, content] of Object.entries(antigravityPluginFiles(paths.binFile, nodePath))) {
    const file = join(paths.antigravityPlugin, name);
    let current: string | null = null;
    try {
      current = readFileSync(file, "utf8");
    } catch {
      // まだない
    }
    if (current === content) continue;
    mkdirSync(paths.antigravityPlugin, { recursive: true, mode: 0o755 });
    writeFileAtomic(file, content, 0o644);
    changed = true;
  }
  return changed;
}

/** DeployCast が置いたプラグインのフォルダだけを消す（目印の plugin.json が DeployCast のものか確かめる） */
export function removeAntigravityPlugin(paths: Paths): void {
  try {
    const manifest = JSON.parse(readFileSync(join(paths.antigravityPlugin, "plugin.json"), "utf8")) as { name?: unknown };
    if (manifest.name !== PLUGIN_MANIFEST.name) return;
  } catch {
    return;
  }
  rmSync(paths.antigravityPlugin, { recursive: true, force: true });
}

/**
 * この PC のキーがまだ使えるか（ADR 0033）。使えれば、承認をとばして本体と hooks だけを入れ替える。
 * 古いサーバーで確かめる入口がない・通信できないときは false（いつもどおり承認から）
 */
async function stillConnected(doFetch: typeof fetch, apiUrl: string, apiKey: string): Promise<boolean> {
  try {
    const res = await doFetch(new URL("/v1/cli/check", apiUrl), { method: "POST", headers: { authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(10_000) });
    return res.ok;
  } catch {
    return false;
  }
}

export type RunCommand = (cmd: string, args: readonly string[]) => boolean;

const defaultRunCommand: RunCommand = (cmd, args) => {
  try {
    return spawnSync(cmd, args, { stdio: "ignore", timeout: 30_000 }).status === 0;
  } catch {
    return false;
  }
};

/** MCP サーバーの登録名。progress.ts は名前に deploycast を含むものを DeployCast とみなす */
const MCP_NAME = "deploycast";
/** 前の名前での登録。入れ直すとき・外すときに一緒に消す */
const LEGACY_MCP_NAME = "atoikura";

function mcpCommands(binFile: string, tool: "claude-code" | "codex"): { remove: [string, string[]]; add: [string, string[]] } {
  return tool === "codex"
    ? { remove: ["codex", ["mcp", "remove", MCP_NAME]], add: ["codex", ["mcp", "add", MCP_NAME, "--", "node", binFile, "mcp"]] }
    : {
        remove: ["claude", ["mcp", "remove", MCP_NAME, "--scope", "user"]],
        add: ["claude", ["mcp", "add", "--scope", "user", MCP_NAME, "--", "node", binFile, "mcp"]],
      };
}

/** 前の名前（atoikura）での MCP の登録を消す。なければ何もしない */
function removeLegacyMcp(tool: "claude-code" | "codex", run: RunCommand): void {
  if (tool === "codex") run("codex", ["mcp", "remove", LEGACY_MCP_NAME]);
  else run("claude", ["mcp", "remove", LEGACY_MCP_NAME, "--scope", "user"]);
}

/** 登録し直す（前の登録は消してから足す。何度実行しても同じ結果になる）。CLI が見つからないなどで失敗したら false */
export function registerMcp(binFile: string, tool: "claude-code" | "codex", run: RunCommand = defaultRunCommand): boolean {
  const c = mcpCommands(binFile, tool);
  run(c.remove[0], c.remove[1]);
  removeLegacyMcp(tool, run);
  return run(c.add[0], c.add[1]);
}

export async function runInit(deps: InitDeps): Promise<void> {
  const print = deps.print ?? ((line: string) => process.stdout.write(`${line}\n`));
  const doFetch = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = deps.now ?? (() => new Date());
  // 改名前（アトイクラ）の置き場所に記録があれば、先に引き継ぐ（ADR 0028）
  if ((importLegacyHome(deps.paths) ?? 0) > 0) print("アトイクラのときの記録を引き継ぎました。");

  // すでに接続している PC（同じ送信先で、読み取り用キーもある）なら、承認をとばして本体と hooks だけを入れ替える（ADR 0033）。
  // 自動更新のない古い版から上げるとき、コマンド1つで終わるように
  const existing = readCredentials(deps.paths.credentials);
  if (deps.reconnect !== true && existing !== null && existing.apiUrl === deps.apiUrl && existing.readKey !== undefined && (await stillConnected(doFetch, deps.apiUrl, existing.apiKey))) {
    print(`このPCはもう接続されているので、承認は省きました。記録ツールを ${CLI_VERSION} にしました。`);
    finishSetup(deps, { apiKey: existing.apiKey, repoKey: existing.repoKey, readKey: existing.readKey }, print, now);
    print("これからは、新しい版が出ると自動で更新されます（止めるときは deploycast auto-update off）。");
    return;
  }

  const authRes = await doFetch(new URL("/v1/cli/authorize", deps.apiUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ deviceName: hostname().slice(0, 100) }),
  });
  if (!authRes.ok) throw new Error(`承認の開始に失敗しました（HTTP ${authRes.status}）`);
  const auth = authorizeResponse.parse(await authRes.json());

  print("ブラウザで次のページを開き、「このPCを接続」を押してください。");
  print(`  ${auth.verificationUri}`);
  print(`  確認コード：${auth.userCode}`);
  (deps.openBrowser ?? openBrowser)(auth.verificationUri);

  const deadline = now().getTime() + auth.expiresIn * 1000;
  let token: z.infer<typeof tokenResponse> | null = null;
  while (now().getTime() < deadline) {
    await sleep(auth.interval * 1000);
    const res = await doFetch(new URL("/v1/cli/token", deps.apiUrl), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceCode: auth.deviceCode }),
    });
    if (res.status === 428) continue; // まだ承認されていない
    if (res.status === 410) throw new Error("承認の期限が切れました。もう一度 init を実行してください。");
    if (res.status === 403) throw new Error("接続が拒否されました。");
    if (!res.ok) throw new Error(`承認の確認に失敗しました（HTTP ${res.status}）`);
    token = tokenResponse.parse(await res.json());
    break;
  }
  if (token === null) throw new Error("承認の期限が切れました。もう一度 init を実行してください。");
  finishSetup(deps, token, print, now);
}

/** キーを保存し、本体をコピーして、hooks と MCP サーバーを登録する */
function finishSetup(deps: InitDeps, token: z.infer<typeof tokenResponse>, print: (line: string) => void, now: () => Date): void {
  writeCredentials(deps.paths.credentials, { ...token, apiUrl: deps.apiUrl });
  installSelf(deps.selfPath, deps.paths.binFile);
  // この版の hooks と MCP サーバーをこれから登録するので、自動更新のあとの当て直しは要らない（ADR 0033）
  writeUpdateState(deps.paths, { ...readUpdateState(deps.paths), appliedVersion: CLI_VERSION });
  const backup = writeSettings(deps.paths.claudeSettings, addHooks(readSettings(deps.paths.claudeSettings), deps.paths.binFile), now());
  // Codex を使っている PC なら、Codex にも hooks を入れる
  const codexBackup = existsSync(deps.paths.codexHome)
    ? writeSettings(deps.paths.codexHooks, addHooks(readSettings(deps.paths.codexHooks), deps.paths.binFile, "codex"), now())
    : undefined;
  // Antigravity を使っている PC なら、プラグインを置く（ユーザーの設定ファイルは書き換えない。ADR 0037）
  const antigravity = existsSync(deps.paths.geminiHome);
  if (antigravity) installAntigravityPlugin(deps.paths, deps.nodePath ?? process.execPath);

  const tools = ["Claude Code", ...(codexBackup === undefined ? [] : ["Codex"]), ...(antigravity ? ["Antigravity"] : [])];
  print(`接続しました。${tools.join("・")} の使用量が自動で記録されます。`);
  print("  使用量は PC の中で数えるだけなので、AI の利用料はかかりません。");
  if (backup !== null) print(`  元の設定のバックアップ：${backup}`);
  if (codexBackup != null) print(`  元の Codex の設定のバックアップ：${codexBackup}`);
  if (antigravity) print(`  Antigravity には DeployCast のプラグインを置きました：${deps.paths.antigravityPlugin}（hooks と MCP サーバー。開いている Antigravity は再起動してください）`);
  // MCP サーバーの登録（読み取り用キーがあるときだけ使える）。登録できなかったときだけ、手で登録するコマンドを出す
  if (token.readKey !== undefined) {
    const run = deps.runCommand ?? defaultRunCommand;
    const failed: string[] = [];
    if (!registerMcp(deps.paths.binFile, "claude-code", run)) failed.push(`claude mcp add --scope user ${MCP_NAME} -- node ${deps.paths.binFile} mcp`);
    if (codexBackup !== undefined && !registerMcp(deps.paths.binFile, "codex", run)) failed.push(`codex mcp add ${MCP_NAME} -- node ${deps.paths.binFile} mcp`);
    if (failed.length === 0) print("  機能ごとのコストを記録するための MCP サーバーも登録しました。");
    else {
      print("");
      print("MCP サーバーを自動で登録できませんでした。機能ごとのコストを記録するには、次を実行してください：");
      for (const f of failed) print(`  ${f}`);
    }
  }
  // Codex は、人が確認して信頼するまで hooks を動かさない（2026-10-14 に確認）。黙って記録されないのを防ぐ
  if (codexBackup !== undefined) {
    print("");
    print("Codex を使うときは、最初に1回だけ hooks を信頼してください。信頼するまで Codex の使用量は記録されません：");
    print("  Codex を開き、「hooks need review」と出たら、または /hooks から、DeployCast（deploycast.mjs hook …）の hooks を信頼する");
  }
}

/**
 * 自動更新で新しい版になったとき、hooks と MCP サーバーの登録をこの版のものに当て直す（ADR 0033）。
 * キー・設定は変えない。hooks は変わったときだけ書く（バックアップを増やさない）。
 * Codex は、init のあとに入れた PC（CODEX_HOME がある）にも入れる。Codex が hooks を動かすのは、人が /hooks で信頼してから
 */
export function reapplySetup(paths: Paths, now: Date = new Date(), run: RunCommand = defaultRunCommand, nodePath: string = process.execPath): void {
  const rewrite = (path: string, tool: "claude-code" | "codex") => {
    const current = readSettings(path);
    const next = addHooks(current, paths.binFile, tool);
    if (JSON.stringify(next) !== JSON.stringify(current)) writeSettings(path, next, now);
  };
  rewrite(paths.claudeSettings, "claude-code");
  const codex = existsSync(paths.codexHome);
  if (codex) rewrite(paths.codexHooks, "codex");
  // Antigravity：init のあとに入れた PC にも置く。MCP サーバーもプラグインの中なので、ここで当て直す
  if (existsSync(paths.geminiHome)) installAntigravityPlugin(paths, nodePath);
  if (readCredentials(paths.credentials)?.readKey !== undefined) {
    registerMcp(paths.binFile, "claude-code", run);
    if (codex) registerMcp(paths.binFile, "codex", run);
  }
  writeUpdateState(paths, { ...readUpdateState(paths), appliedVersion: CLI_VERSION });
}

/** hooks と MCP サーバーの登録を外す（キーは呼び出し元が消す）。記録済みのデータはサーバー側に残る */
export function runUninstall(paths: Paths, now: Date = new Date(), run: RunCommand = defaultRunCommand): void {
  writeSettings(paths.claudeSettings, removeHooks(readSettings(paths.claudeSettings)), now);
  if (existsSync(paths.codexHooks)) writeSettings(paths.codexHooks, removeHooks(readSettings(paths.codexHooks)), now);
  removeAntigravityPlugin(paths);
  for (const tool of ["claude-code", "codex"] as const) {
    if (tool === "codex" && !existsSync(paths.codexHome)) continue;
    const c = mcpCommands(paths.binFile, tool).remove;
    run(c[0], c[1]);
    removeLegacyMcp(tool, run);
  }
}

function installSelf(selfPath: string, binFile: string): void {
  if (selfPath === binFile) return;
  mkdirSync(dirname(binFile), { recursive: true, mode: 0o700 });
  copyFileSync(selfPath, binFile);
}

function openBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
  } catch {
    // 開けなくても、表示した URL から手で開ける
  }
}
