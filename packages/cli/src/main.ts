import { spawn } from "node:child_process";
import { realpathSync, rmSync } from "node:fs";
import { defaultOutput, normalizeAntigravity } from "./antigravity.ts";
import { readCredentials } from "./credentials.ts";
import { parseTool, runHook, runSendJob, type SendJob, type Tool } from "./hook.ts";
import { runInit, runUninstall } from "./init.ts";
import { runMcp } from "./mcp.ts";
import { sessionContext, stopNudge } from "./progress.ts";
import { pendingCount } from "./outbox.ts";
import { readConfig, writeConfig } from "./prompt-intents.ts";
import { DEFAULT_API_URL, resolvePaths } from "./paths.ts";
import { readUpdateState } from "./update.ts";
import { CLI_VERSION } from "./version.ts";

const USAGE = `使い方：
  deploycast init [--api-url URL]   このPCを接続し、Claude Code（と Codex・Antigravity）の hooks と MCP サーバーを設定する
                                    （接続済みなら承認を省いて入れ直す。承認からやり直すときは --reconnect）
  deploycast status                 接続状態と送信待ちの件数を表示する
  deploycast uninstall              hooks と MCP サーバーの登録を外し、このPCのキーを削除する
  deploycast prompt-text on|off     やり直しの候補のプロンプト（先頭1,000文字・伏せ字）を、分類のために送るか（既定は on）
  deploycast auto-update on|off     新しい版に自動で更新するか（既定は on。署名を確かめてから入れ替える）
  deploycast mcp                    MCP サーバーとして動く（init が登録する）
  deploycast hook <Event> [--tool codex|antigravity]  （Claude Code・Codex・Antigravity の hooks から呼ばれる）`;

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * 送信を、hook から切り離したプロセスで行う（新しいプロセスグループなので、hook が打ち切られても止まらない）。
 * 仕事の中身は、本文を含まない（セッションID・記録の場所・作業フォルダ・ツール）
 */
function detachSend(job: SendJob): void {
  const child = spawn(process.execPath, [process.argv[1] ?? "", "send", Buffer.from(JSON.stringify(job)).toString("base64url")], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
}

async function main(argv: readonly string[]): Promise<number> {
  const paths = resolvePaths();
  const [command, ...rest] = argv;

  switch (command) {
    case "hook": {
      const tool = rest.includes("--tool") ? parseTool(rest[rest.indexOf("--tool") + 1]) : "claude-code";
      if (tool === "antigravity") {
        await antigravityHook(rest[0] ?? "", await readStdin(), paths);
        return 0;
      }
      // 機能の申告のための hook（ADR 0019）。エージェントに渡す JSON だけを出力する。失敗しても何も出さない
      if (rest.includes("--context") || rest.includes("--nudge")) {
        const stdin = await readStdin();
        const out = await (rest.includes("--context") ? sessionContext : stopNudge)(stdin, { paths }, tool).catch(() => null);
        if (out !== null) process.stdout.write(`${out}\n`);
        return 0;
      }
      await runHook(rest[0] ?? "", await readStdin(), { paths, detach: detachSend }, tool);
      return 0; // hook は常に成功として終わる（エージェントを止めない）
    }
    // hook から切り離して呼ばれる送信（使い方には出さない）
    case "send": {
      const job = parseJob(rest[0]);
      if (job !== null) await runSendJob(job, { paths, selfPath: selfPath() });
      return 0;
    }
    case "init": {
      const i = rest.indexOf("--api-url");
      const apiUrl = (i >= 0 ? rest[i + 1] : undefined) ?? process.env["DEPLOYCAST_API_URL"] ?? DEFAULT_API_URL;
      await runInit({ paths, apiUrl, selfPath: realpathSync(process.argv[1] ?? ""), reconnect: rest.includes("--reconnect") });
      return 0;
    }
    case "status": {
      const creds = readCredentials(paths.credentials);
      console.log(creds === null ? "未接続です。deploycast init を実行してください。" : `接続済み（${creds.apiUrl}）`);
      console.log(`送信待ち：${pendingCount(paths.outboxDir)}件`);
      const update = readUpdateState(paths);
      console.log(`版：${CLI_VERSION}（自動更新：${readConfig(paths).autoUpdate ? "有効" : "止めています"}）`);
      if (update.lastUpdate !== undefined) console.log(`最後の更新：${update.lastUpdate.from} → ${update.lastUpdate.to}（${update.lastUpdate.at}）`);
      return 0;
    }
    // 版だけを出す（自動更新で、入れ替える前の試しの起動に使う）
    case "version": {
      console.log(CLI_VERSION);
      return 0;
    }
    case "auto-update": {
      const v = rest[0];
      if (v === "on" || v === "off") writeConfig(paths, { ...readConfig(paths), autoUpdate: v === "on" });
      else if (v !== undefined) {
        console.log("deploycast auto-update on|off");
        return 1;
      }
      console.log(
        readConfig(paths).autoUpdate
          ? "新しい版が出たら、1日1回まで確かめて自動で更新します（npm の改ざんの確認と DeployCast の署名の確認が通ったときだけ）。"
          : "自動で更新しません。更新するときは npx deploycast@latest init を実行してください。",
      );
      return 0;
    }
    case "prompt-text": {
      const v = rest[0];
      if (v === "on" || v === "off") writeConfig(paths, { ...readConfig(paths), promptText: v === "on" });
      else if (v !== undefined) {
        console.log("deploycast prompt-text on|off");
        return 1;
      }
      console.log(
        readConfig(paths).promptText
          ? "やり直しの候補のプロンプトを、伏せ字にして先頭1,000文字だけ分類のために送ります（サーバーは分類したらすぐ捨てます）。"
          : "プロンプトは送りません。やり直しの候補になったことだけを記録します。",
      );
      return 0;
    }
    case "mcp": {
      await runMcp({ paths, cwd: process.cwd() });
      return 0;
    }
    case "uninstall": {
      runUninstall(paths);
      rmSync(paths.credentials, { force: true });
      console.log("hooks と MCP サーバーの登録を外し、このPCのキーを削除しました。ダッシュボードからキーを無効化することもできます。");
      return 0;
    }
    default:
      console.log(USAGE);
      return command === undefined || command === "help" || command === "--help" ? 0 : 1;
  }
}

/**
 * Antigravity の hook（ADR 0037）。hooks は待たれるので、記録と機能の申告を1つのプロセスで行い、
 * Antigravity が読める JSON を必ず1つ出力する（申告がなければ決まった空の出力。PreToolUse は何も出さない）
 */
async function antigravityHook(event: string, stdin: string, paths: ReturnType<typeof resolvePaths>): Promise<void> {
  const tool: Tool = "antigravity";
  let out: string | null = null;
  try {
    await runHook(event, stdin, { paths, detach: detachSend }, tool);
    const parsed = JSON.parse(stdin) as Record<string, unknown>;
    const normalized = typeof parsed === "object" && parsed !== null ? normalizeAntigravity(event, parsed) : null;
    if (normalized !== null && (event === "SessionStart" || event === "Stop")) {
      const progress = event === "SessionStart" ? sessionContext : stopNudge;
      out = await progress(JSON.stringify(normalized.input), { paths }, tool).catch(() => null);
    }
  } catch {
    // 記録できなくても、Antigravity を止めない
  }
  const fallback = defaultOutput(event);
  if (out !== null) process.stdout.write(`${out}\n`);
  else if (fallback !== null) process.stdout.write(`${fallback}\n`);
}

function selfPath(): string {
  try {
    return realpathSync(process.argv[1] ?? "");
  } catch {
    return process.argv[1] ?? "";
  }
}

function parseJob(arg: string | undefined): SendJob | null {
  try {
    const v = JSON.parse(Buffer.from(arg ?? "", "base64url").toString("utf8")) as { ctx?: Record<string, unknown> };
    const c = v.ctx;
    if (c === undefined || typeof c["sessionId"] !== "string" || (c["tool"] !== "claude-code" && c["tool"] !== "codex" && c["tool"] !== "antigravity")) return null;
    const opt = (k: string): string | null => (typeof c[k] === "string" ? (c[k] as string) : null);
    return { ctx: { sessionId: c["sessionId"], transcriptPath: opt("transcriptPath"), cwd: opt("cwd"), tool: c["tool"] } };
  } catch {
    return null;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  },
);
