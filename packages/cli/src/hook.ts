/**
 * `deploycast hook <Event> [--tool codex|antigravity]` の本体。Claude Code・Codex・Antigravity の hooks から、標準入力に JSON を受け取って呼ばれる。
 * Antigravity の入力は、antigravity.ts で Claude Code の形に読み替えてから扱う（ADR 0037）。
 * 何も出力しない（Codex は SessionStart などの出力をエージェントの文脈に足すため。トークンを増やさない）。
 * 機能の申告のためにエージェントへ出力する hook は別にある（progress.ts。ADR 0019）
 *
 * 守ること：
 * - 何があっても例外で落ちない・エージェントの動作を止めない（hooks は async で登録する）
 * - 入力のうち本文が入る項目（last_assistant_message、tool_input、tool_response）は読まない。
 *   例外：DeployCast 自身の MCP の申告だけ、tool_input の機能の番号を読む（ADR 0019）。ツールの名前は、ファイルの編集かを見分けるのに読む（送らない）
 *   prompt は `/` で始まるときだけ先頭のコマンド名を読む（ADR 0014）。やり直しの候補だけ、伏せ字にした先頭を分類のために送る（ADR 0015）
 * - キーがなければ何もしない
 */
import { join } from "node:path";
import { isGitHubRepo, normalizeRemoteUrl, parseCommand, repoHmac, type ToolName } from "@deploycast/shared";
import { ANTIGRAVITY_HOOK_EVENTS, normalizeAntigravity, promptHash } from "./antigravity.ts";
import { type Credentials, readCredentials } from "./credentials.ts";
import { appendLine, withLock } from "./fs-util.ts";
import { interruptedSessions } from "./recover.ts";
import { gitState } from "./git.ts";
import { importLegacyHome } from "./legacy.ts";
import { claimDailyCount, countRepoLines } from "./repo-lines.ts";
import { enqueue, flush } from "./outbox.ts";
import type { Paths } from "./paths.ts";
import { isEditTool, markFromTool, refreshTaskCache } from "./progress.ts";
import { checkPrompt, flushPrompts, promptItem, queuePrompt, readConfig } from "./prompt-intents.ts";
import { detectSubscription } from "./subscription.ts";
import { buildSnapshot, lockPath, readEvents, recordEvent, safeId, type SessionContext, type SessionEvent } from "./session.ts";
import { reapplySetup } from "./init.ts";
import { isInstalledBinary, maybeAutoUpdate, readUpdateState } from "./update.ts";
import { CLI_VERSION } from "./version.ts";

export const HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PermissionRequest",
  "PermissionDenied",
  "PostToolUse",
  "PostToolUseFailure",
  "PostModelSwitch",
  "PreCompact",
  "Stop",
  "StopFailure",
  "SessionEnd",
] as const;
export type HookEvent = (typeof HOOK_EVENTS)[number];

/** Codex の hooks で使うイベント（要件 §4.1.5。2026-10-08 に公式ドキュメントで確認） */
export const CODEX_HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "PermissionRequest", "PreCompact", "Stop", "Interrupt", "SessionEnd"] as const;

export type Tool = ToolName;

export function parseTool(value: string | undefined): Tool {
  return value === "codex" || value === "antigravity" ? value : "claude-code";
}

export interface HookDeps {
  paths: Paths;
  now?: () => Date;
  fetch?: typeof fetch;
  env?: Record<string, string | undefined>;
  /**
   * 送信を、hook とは別の切り離したプロセスに任せる（main が渡す）。
   * `codex exec` などは終わるとすぐ hook のプロセスを打ち切るので、hook の中で送ると途中で止まることがある。
   * 渡されなければ hook の中で送る（テスト）
   */
  detach?: (job: SendJob) => void;
  /** 今動いている本体のパス（自動更新は bin/deploycast.mjs として動いているときだけ。ADR 0033）。渡されなければ更新しない */
  selfPath?: string;
}

/** 切り離したプロセスに渡す、送信の仕事 */
export interface SendJob {
  ctx: SessionContext;
}

function str(input: Record<string, unknown>, key: string): string | null {
  const v = input[key];
  return typeof v === "string" && v.length > 0 ? v : null;
}

export async function runHook(event: string, stdin: string, deps: HookDeps, tool: Tool = "claude-code"): Promise<void> {
  try {
    await handle(event, stdin, deps, tool);
  } catch (err) {
    log(deps.paths, `hook ${event} failed: ${err instanceof Error ? err.name : "error"}`);
  }
}

async function handle(event: string, stdin: string, deps: HookDeps, tool: Tool): Promise<void> {
  const allowed: readonly string[] = tool === "codex" ? CODEX_HOOK_EVENTS : tool === "antigravity" ? ANTIGRAVITY_HOOK_EVENTS : HOOK_EVENTS;
  if (!allowed.includes(event)) return;
  // 改名前の置き場所の記録を、1度だけ引き継ぐ（ADR 0028）
  try {
    importLegacyHome(deps.paths);
  } catch (err) {
    log(deps.paths, `legacy import failed: ${err instanceof Error ? err.name : "error"}`);
  }
  const creds = readCredentials(deps.paths.credentials);
  if (creds === null) return;

  let parsed: unknown;
  try {
    parsed = JSON.parse(stdin);
  } catch {
    return;
  }
  if (typeof parsed !== "object" || parsed === null) return;
  let input = parsed as Record<string, unknown>;
  if (tool === "antigravity") {
    const normalized = normalizeAntigravity(event, input);
    if (normalized === null) return;
    event = normalized.event;
    input = normalized.input;
  }
  const sessionId = str(input, "session_id");
  if (sessionId === null) return;

  const now = (deps.now ?? (() => new Date()))();
  const t = now.toISOString();
  const ctx: SessionContext = {
    sessionId,
    transcriptPath: str(input, "transcript_path"),
    cwd: str(input, "cwd"),
    tool,
  };
  const { stateDir } = deps.paths;

  switch (event as HookEvent | "Interrupt") {
    case "SessionStart": {
      const git = ctx.cwd !== null ? gitState(ctx.cwd) : null;
      const hmac = (await hmacForRemote(creds, git?.remoteUrl ?? null)) ?? parentRepoHmac(stateDir, sessionId, deps.env ?? process.env, ctx.cwd);
      recordEvent(stateDir, sessionId, {
        e: "start",
        t,
        source: str(input, "source"),
        model: str(input, "model"),
        head: git?.head ?? null,
        repoHmac: hmac,
      });
      // Antigravity の hooks は待たれるので、行数と機能の一覧は送信のとき（切り離したプロセス）に回す（ADR 0037）
      if (tool === "antigravity") return;
      // リポジトリ全体の行数は1日1回だけ数える（hooks は async なので、エージェントを待たせない）
      if (ctx.cwd !== null && hmac !== null && git?.head != null) countLinesOnceADay(stateDir, sessionId, ctx.cwd, hmac, git.head, now);
      // 機能の一覧を、次の SessionStart のために更新しておく（ADR 0019）
      if (hmac !== null) await refreshTaskCache(deps.paths, creds, hmac, tool, { now, timeoutMs: 3_000, ...(deps.fetch ? { fetch: deps.fetch } : {}) });
      return;
    }
    case "UserPromptSubmit": {
      // コマンドの名前と、引数が決まった言葉かどうかだけを残す。
      // やり直しの候補なら、伏せ字にした先頭だけを送信待ちに置く。プロンプトの文章はイベントログには書かない
      const prompt = str(input, "prompt") ?? str(input, "user_prompt") ?? "";
      const cmd = parseCommand(prompt);
      const all = readEvents(stateDir, sessionId);
      const prior = all.filter((ev) => ev.e === "prompt");
      const last = prior.at(-1);
      // Antigravity：Stop の hook で続けさせた（申告を促した）あとのモデルの呼び出しは、ユーザーのプロンプトではない（ADR 0037）
      const ph = tool === "antigravity" ? promptHash(prompt) : undefined;
      if (ph !== undefined && last?.ph === ph && all.findLastIndex((ev) => ev.e === "nudge") > all.lastIndexOf(last)) return;
      const decision = checkPrompt(prompt, ctx.cwd, last === undefined ? null : { branch: last.br ?? null, head: last.hd ?? null });
      const send = decision.check !== "none" && readConfig(deps.paths).promptText;
      recordEvent(stateDir, sessionId, {
        e: "prompt",
        t,
        mode: str(input, "permission_mode")?.slice(0, 40) ?? null,
        cmd: cmd?.command ?? null,
        arg: cmd?.commandArg ?? null,
        chk: decision.check === "none" || send ? decision.check : "not_sent",
        br: decision.branch,
        hd: decision.head,
        ...(ph === undefined ? {} : { ph }),
      });
      if (send && decision.check !== "none") {
        await queuePrompt(stateDir, safeId(sessionId), sessionId, promptItem(prompt, prior.length, t, decision.check));
      }
      return;
    }
    // ツールの中身（tool_input）は読まない。発火したことだけを記録する
    case "PreToolUse":
      recordEvent(stateDir, sessionId, { e: "toolStart", t });
      return;
    case "PermissionRequest":
      recordEvent(stateDir, sessionId, { e: "ask", t });
      return;
    case "PermissionDenied":
      recordEvent(stateDir, sessionId, { e: "denied", t });
      return;
    case "PostToolUse":
    case "PostToolUseFailure": {
      const toolName = str(input, "tool_name");
      const ms = input["duration_ms"];
      recordEvent(stateDir, sessionId, {
        e: "tool",
        t,
        ok: event === "PostToolUse",
        ...(isEditTool(toolName) ? { edit: true } : {}),
        ...(typeof ms === "number" && Number.isFinite(ms) && ms >= 0 ? { ms: Math.round(ms) } : {}),
      });
      const mark = event === "PostToolUse" ? markFromTool(toolName, input["tool_input"]) : null;
      if (mark !== null) recordEvent(stateDir, sessionId, { e: "mark", t, ...mark });
      return;
    }
    case "PostModelSwitch": {
      const from = str(input, "from_model");
      const to = str(input, "to_model");
      if (from !== null && to !== null) recordEvent(stateDir, sessionId, { e: "switch", t, from, to });
      return;
    }
    // コンテキストの圧縮（手動の /compact か、自動か）。中身は読まない
    case "PreCompact": {
      const trigger = str(input, "trigger");
      recordEvent(stateDir, sessionId, { e: "compact", t, auto: trigger === "auto" ? true : trigger === "manual" ? false : null });
      return;
    }
    case "StopFailure":
      recordEvent(stateDir, sessionId, {
        e: "failure",
        t,
        kind: (str(input, "error_type") ?? str(input, "error") ?? "unknown").slice(0, 60),
      });
      return;
    // Codex：実行中のターンが中断された（Claude Code では、Stop が来ないまま次のプロンプトが来ることで分かる）
    case "Interrupt":
      recordEvent(stateDir, sessionId, { e: "interrupt", t });
      return;
    case "Stop":
      recordEvent(stateDir, sessionId, { e: "stop", t });
      if (deps.detach !== undefined) deps.detach({ ctx });
      else await snapshotAndSend(ctx, creds, deps, now, 5_000);
      return;
    case "SessionEnd": {
      const end: SessionEvent = { e: "end", t, reason: str(input, "reason") };
      recordEvent(stateDir, sessionId, end);
      // 終了時は時間が限られるので、hook の中では短く試すだけにする。送れなければ次の hook で再送される
      if (deps.detach !== undefined) deps.detach({ ctx });
      else await snapshotAndSend(ctx, creds, deps, now, 1_000);
      return;
    }
  }
}

/**
 * 切り離したプロセスでの送信。hook に打ち切られないので、待ち時間を長めに取る。
 * ついでに、前に送信の途中で止まったセッションを送り直す
 */
export async function runSendJob(job: SendJob, deps: HookDeps): Promise<void> {
  try {
    const creds = readCredentials(deps.paths.credentials);
    if (creds === null) return;
    const now = (deps.now ?? (() => new Date()))();
    // 自動更新で新しい版になって初めて動いたら、hooks と MCP サーバーの登録を当て直す（ADR 0033）
    if (isInstalledBinary(deps.selfPath, deps.paths.binFile) && readUpdateState(deps.paths).appliedVersion !== CLI_VERSION) {
      try {
        reapplySetup(deps.paths, now);
      } catch (err) {
        log(deps.paths, `reapply setup failed: ${err instanceof Error ? err.name : "error"}`);
      }
    }
    const events = readEvents(deps.paths.stateDir, job.ctx.sessionId);
    // Antigravity は SessionStart で数えていないので、ここで1日1回だけ数える（ADR 0037）
    if (job.ctx.tool === "antigravity" && job.ctx.cwd !== null && !events.some((e) => e.e === "lines")) {
      const start = events.find((e) => e.e === "start");
      if (start?.e === "start" && start.repoHmac !== null && start.head !== null) countLinesOnceADay(deps.paths.stateDir, job.ctx.sessionId, job.ctx.cwd, start.repoHmac, start.head, now);
    }
    if (events.length > 0) await snapshotAndSend(job.ctx, creds, deps, now, 10_000, 15_000);
    // 送り直す分は、このプロセスの起動元とは関係がないので、環境変数から起動元を決めない（作業フォルダからだけ決める）
    for (const ctx of interruptedSessions(deps.paths, now, job.ctx.sessionId)) await snapshotAndSend(ctx, creds, { ...deps, env: {} }, now, 10_000, 15_000);
    // 送ったあとで、1日1回まで新しい版を確かめる（送信を遅らせない。ほかの送信と重なったら今回は見送る）
    if (deps.selfPath !== undefined) {
      const selfPath = deps.selfPath;
      await withLock(
        join(deps.paths.root, "update.lock"),
        async () => {
          const r = await maybeAutoUpdate({ paths: deps.paths, selfPath, now, ...(deps.fetch ? { fetch: deps.fetch } : {}) }, readConfig(deps.paths).autoUpdate);
          if (r.kind === "updated") log(deps.paths, `updated ${r.from} -> ${r.to}`);
          if (r.kind === "rejected") log(deps.paths, `update rejected: ${r.reason}`);
        },
        0,
      );
    }
  } catch (err) {
    log(deps.paths, `send failed: ${err instanceof Error ? err.name : "error"}`);
  }
}

async function snapshotAndSend(
  ctx: SessionContext,
  creds: Credentials,
  deps: HookDeps,
  now: Date,
  timeoutMs: number,
  lockWaitMs?: number,
): Promise<void> {
  const { stateDir, outboxDir } = deps.paths;
  let hmac: string | null = null;
  await withLock(lockPath(stateDir, ctx.sessionId), async () => {
    const snapshot = buildSnapshot(stateDir, ctx, now);
    // init の前から開いていたセッションには SessionStart が来ていない。そのときは今の作業フォルダからリポジトリを決める
    if (snapshot.repoHmac === null && ctx.cwd !== null) snapshot.repoHmac = await hmacForRemote(creds, gitState(ctx.cwd).remoteUrl);
    if (snapshot.repoHmac === null) snapshot.repoHmac = parentRepoHmac(stateDir, ctx.sessionId, deps.env ?? process.env, ctx.cwd);
    hmac = snapshot.repoHmac;
    // やり直しの候補のプロンプトを送る設定（研究用に、その時点の設定を残す）
    snapshot.promptTextEnabled = readConfig(deps.paths).promptText;
    // サブスクのプランの名前だけ（ADR 0022）。読めなければ送らない
    const subscription = detectSubscription(deps.paths, ctx.tool);
    if (subscription !== null) snapshot.subscription = subscription;
    snapshot.cliVersion = CLI_VERSION;
    enqueue(outboxDir, snapshot);
  }, lockWaitMs);
  await withLock(`${outboxDir}.lock`, async () => {
    const result = await flush(outboxDir, creds, { ...(deps.fetch ? { fetch: deps.fetch } : {}), timeoutMs });
    if (result.kind === "unauthorized") log(deps.paths, "send rejected: API key is invalid or revoked");
    const rejected = result.kind === "rejected" ? result.count : result.kind === "sent" ? result.rejected : 0;
    if (rejected > 0) log(deps.paths, `send rejected: ${rejected} snapshot(s) moved to outbox/rejected`);
  });
  // スナップショットの後に送る（サーバーはセッションが保存されてから分類する。まだなら次の hook で送り直す）
  await flushPrompts(deps.paths, creds, { ...(deps.fetch ? { fetch: deps.fetch } : {}), timeoutMs, now });
  // 機能の一覧（完了の反映など）を更新しておく（ADR 0019）
  if (hmac !== null) await refreshTaskCache(deps.paths, creds, hmac, ctx.tool, { now, timeoutMs, ...(deps.fetch ? { fetch: deps.fetch } : {}) });
}

/** リポジトリ全体の言語ごとの行数を、リポジトリごとに1日1回だけ数えて記録する（ADR 0010） */
function countLinesOnceADay(stateDir: string, sessionId: string, cwd: string, hmac: string, head: string, now: Date): void {
  if (!claimDailyCount(stateDir, hmac, now)) return;
  const lines = countRepoLines(cwd, head, now);
  if (lines !== null) recordEvent(stateDir, sessionId, { e: "lines", t: now.toISOString(), lines });
}

async function hmacForRemote(creds: Credentials, remoteUrl: string | null): Promise<string | null> {
  if (remoteUrl === null) return null;
  const normalized = normalizeRemoteUrl(remoteUrl);
  if (normalized === null || !isGitHubRepo(normalized)) return null;
  return repoHmac(creds.repoKey, normalized);
}

/**
 * 作業フォルダがリポジトリでないとき、起動元の Claude Code のセッションのリポジトリを使う。
 * Claude Code から動かした Codex などは、一時フォルダで作業していても、その案件の作業なので。
 * 起動元は、Claude Code が子のプロセスに渡す CLAUDE_CODE_SESSION_ID で分かる（自分自身の ID なら起動元ではない）
 */
export function parentRepoHmac(stateDir: string, sessionId: string, env: Record<string, string | undefined>, cwd: string | null): string | null {
  for (const parent of [env["CLAUDE_CODE_SESSION_ID"], scratchpadSession(cwd)]) {
    if (parent === undefined || parent === null || parent.length === 0 || parent === sessionId) continue;
    const hmac = readEvents(stateDir, parent).flatMap((e) => (e.e === "start" && e.repoHmac !== null ? [e.repoHmac] : [])).at(-1);
    if (hmac !== undefined) return hmac;
  }
  return null;
}

/**
 * Claude Code の一時フォルダ（…/claude-<uid>/<プロジェクト>/<セッションID>/scratchpad）の中なら、そのセッションの ID。
 * 環境変数が引き継がれなかったときや、送り直し（環境変数が残っていない）のときに使う
 */
export function scratchpadSession(cwd: string | null): string | null {
  return cwd?.match(/\/claude-\d+\/[^/]+\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/)?.[1] ?? null;
}

/** ログには本文やパスを書かない。イベント名と結果の種類だけ */
function log(paths: Paths, message: string): void {
  try {
    appendLine(paths.logFile, `${new Date().toISOString()} ${message}`);
  } catch {
    // ログも書けないなら諦める
  }
}
