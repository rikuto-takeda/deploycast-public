/**
 * やり直しの候補のプロンプトを選び、分類のために送る（ADR 0015）。
 *
 * - 候補：キーワードに当たる、または直前のプロンプトと同じ作業（同じブランチ・その間にコミットなし・作業中の変更あり）
 * - 送るのは伏せ字にした先頭 PROMPT_TEXT_MAX 文字だけ。送るまでは PC の中に 0600 で置き、送ったら消す
 * - `deploycast prompt-text off` で送らない（候補になったことだけを記録する）
 */
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { matchesReworkKeyword, maskPrompt, type PromptCheck, type PromptIntentRequest } from "@deploycast/shared";
import type { Credentials } from "./credentials.ts";
import { appendLine, withLock, writeFileAtomic } from "./fs-util.ts";
import { git, gitState } from "./git.ts";
import type { Paths } from "./paths.ts";
import { unobservedTurnCount } from "./session.ts";

/** 送れないまま置いておく上限 */
const MAX_AGE_MS = 7 * 86_400_000;
const BATCH = 20;
const SUFFIX = ".prompts.jsonl";

type Item = PromptIntentRequest["items"][number];

export interface CliConfig {
  /** やり直しの候補のプロンプトを分類のために送るか（既定は送る） */
  promptText: boolean;
  /** CLI を自動で更新するか（既定は更新する。ADR 0033） */
  autoUpdate: boolean;
}

export function readConfig(paths: Paths): CliConfig {
  try {
    const raw = JSON.parse(readFileSync(paths.config, "utf8")) as Partial<CliConfig>;
    return { promptText: raw.promptText !== false, autoUpdate: raw.autoUpdate !== false };
  } catch {
    return { promptText: true, autoUpdate: true };
  }
}

export function writeConfig(paths: Paths, config: CliConfig): void {
  writeFileAtomic(paths.config, `${JSON.stringify(config, null, 2)}\n`);
}

export interface PrevPrompt {
  branch: string | null;
  head: string | null;
}

export interface PromptDecision {
  check: Exclude<PromptCheck, "not_sent">;
  branch: string | null;
  head: string | null;
}

/** プロンプトがやり直しの候補かを決める。プロンプトの文章はここでしか見ない */
export function checkPrompt(prompt: string, cwd: string | null, prev: PrevPrompt | null): PromptDecision {
  const state = cwd === null ? { branch: null, head: null } : gitState(cwd);
  const base = { branch: state.branch, head: state.head };
  // コマンドは ADR 0014 で別に数える
  if (prompt.startsWith("/") || prompt.trim().length === 0) return { check: "none", ...base };
  if (matchesReworkKeyword(prompt)) return { check: "keyword", ...base };
  const sameWork =
    cwd !== null &&
    prev !== null &&
    state.head !== null &&
    prev.head === state.head &&
    prev.branch === state.branch &&
    (git(cwd, ["status", "--porcelain", "--untracked-files=no"]) ?? "").length > 0;
  return { check: sameWork ? "same_work" : "none", ...base };
}

function queueFile(stateDir: string, safeSessionId: string): string {
  return join(stateDir, `${safeSessionId}${SUFFIX}`);
}

function lockFile(stateDir: string): string {
  return join(stateDir, "prompts.lock");
}

export async function queuePrompt(stateDir: string, safeSessionId: string, sessionId: string, item: Item): Promise<void> {
  await withLock(lockFile(stateDir), async () => {
    appendLine(queueFile(stateDir, safeSessionId), JSON.stringify({ sessionId, ...item }));
  });
}

type Queued = Item & { sessionId: string };

function readQueue(path: string): Queued[] {
  const out: Queued[] = [];
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (line.length === 0) continue;
      try {
        out.push(JSON.parse(line) as Queued);
      } catch {
        // 壊れた行は捨てる
      }
    }
  } catch {
    // ない
  }
  return out;
}

function rewrite(path: string, keep: Queued[]): void {
  if (keep.length === 0) rmSync(path, { force: true });
  else writeFileAtomic(path, `${keep.map((q) => JSON.stringify(q)).join("\n")}\n`);
}

/**
 * 置いてあるプロンプトを送る。
 * - 受け付けられた（2xx）か、形式エラー（400）なら消す
 * - セッションがまだ保存されていない（409）・通信エラー・5xx は残して次の hook で送り直す
 * - 送らない設定なら、送らずに消す
 */
export async function flushPrompts(
  paths: Paths,
  creds: Credentials,
  options: { fetch?: typeof fetch; timeoutMs?: number; now?: Date } = {},
): Promise<void> {
  const { stateDir } = paths;
  const enabled = readConfig(paths).promptText;
  const now = (options.now ?? new Date()).getTime();
  await withLock(lockFile(stateDir), async () => {
    let names: string[];
    try {
      names = readdirSync(stateDir).filter((f) => f.endsWith(SUFFIX));
    } catch {
      return;
    }
    for (const name of names) {
      const path = join(stateDir, name);
      const fresh = readQueue(path).filter((q) => now - Date.parse(q.startedAt) < MAX_AGE_MS);
      if (!enabled || fresh.length === 0) {
        rmSync(path, { force: true });
        continue;
      }
      const sessionId = fresh[0]?.sessionId ?? "";
      const offset = unobservedTurnCount(stateDir, sessionId);
      const batch = fresh.slice(0, BATCH);
      const body: PromptIntentRequest = {
        sessionId,
        // 会話の記録から数えたターンがあれば、その数だけ後ろにずらす（スナップショットと同じ番号にする。ADR 0034）
        items: batch.map(({ turnIndex, startedAt, trigger, text }) => ({ turnIndex: turnIndex + offset, startedAt, trigger, text })),
      };
      let status: number;
      try {
        const res = await (options.fetch ?? fetch)(new URL("/v1/prompt-intents", creds.apiUrl), {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${creds.apiKey}` },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(options.timeoutMs ?? 5_000),
        });
        status = res.status;
      } catch {
        return; // 通信できない：ほかのセッションの分も次に回す
      }
      if ((status >= 200 && status < 300) || status === 400) rewrite(path, fresh.slice(BATCH));
      else rewrite(path, fresh);
      if (status === 401 || status === 403) return;
    }
  });
}

/** 送る前の形にする（伏せ字と長さの上限） */
export function promptItem(prompt: string, turnIndex: number, startedAt: string, trigger: "keyword" | "same_work"): Item {
  return { turnIndex, startedAt, trigger, text: maskPrompt(prompt) };
}
