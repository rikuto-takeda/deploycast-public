/**
 * 送信の途中で止まったセッションを見つけて、送り直すための情報を組み立てる。
 * hook のプロセスが打ち切られると（`codex exec` の終了など）、セッションのロック（<id>.lock）が残る。
 * 古いロックが残っていて、ターンの終わりか終了が記録されているセッションは、まだ送れていない。
 * 送り直しには会話の記録の場所と作業フォルダが要るが、イベントログには残していないので、記録のファイルから探す
 */
import { readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { findAntigravityTranscript } from "./antigravity.ts";
import { LOCK_STALE_MS } from "./fs-util.ts";
import type { Paths } from "./paths.ts";
import { readEvents, safeId, type SessionContext } from "./session.ts";

/** 1回に送り直す数の上限（hook のたびに少しずつ片づける） */
const MAX_PER_RUN = 5;

export function interruptedSessions(paths: Paths, now: Date, exclude: string): SessionContext[] {
  const ids = staleLocks(paths.stateDir, now).filter((id) => id !== safeId(exclude));
  if (ids.length === 0) return [];
  const rollouts = codexRollouts(paths.codexHome);
  const out: SessionContext[] = [];
  for (const id of ids) {
    if (out.length >= MAX_PER_RUN) break;
    if (!readEvents(paths.stateDir, id).some((e) => e.e === "stop" || e.e === "end")) continue;
    const ctx = locate(id, paths, rollouts);
    // 記録が見つからなければ送り直せない。毎回探さないよう、目印のロックを外す
    if (ctx === null) rmSync(join(paths.stateDir, `${id}.lock`), { recursive: true, force: true });
    else out.push(ctx);
  }
  return out;
}

function staleLocks(stateDir: string, now: Date): string[] {
  let names: string[];
  try {
    names = readdirSync(stateDir);
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith(".lock") && n !== "prompts.lock")
    .flatMap((n) => {
      try {
        const st = statSync(join(stateDir, n));
        return st.isDirectory() && now.getTime() - st.mtimeMs > LOCK_STALE_MS ? [{ id: n.slice(0, -".lock".length), at: st.mtimeMs }] : [];
      } catch {
        return [];
      }
    })
    .sort((a, b) => b.at - a.at)
    .map((x) => x.id);
}

/** Codex の記録（<CODEX_HOME>/sessions/年/月/日/rollout-…-<セッションID>.jsonl）をセッションIDで引けるようにする */
function codexRollouts(codexHome: string): Map<string, string> {
  const map = new Map<string, string>();
  const walk = (dir: string, depth: number): void => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const p = join(dir, n);
      if (depth < 3) walk(p, depth + 1);
      else if (n.startsWith("rollout-") && n.endsWith(".jsonl")) map.set(n.slice(-"xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx.jsonl".length, -".jsonl".length), p);
    }
  };
  walk(join(codexHome, "sessions"), 0);
  return map;
}

function locate(id: string, paths: Paths, rollouts: Map<string, string>): SessionContext | null {
  const rollout = rollouts.get(id);
  if (rollout !== undefined) return { sessionId: id, transcriptPath: rollout, cwd: codexCwd(rollout), tool: "codex" };
  // Antigravity：会話の記録に作業フォルダはない（リポジトリは開始のときに記録したものを使う。ADR 0037）
  const antigravity = findAntigravityTranscript(paths.geminiHome, id);
  if (antigravity !== null) return { sessionId: id, transcriptPath: antigravity, cwd: null, tool: "antigravity" };
  const projects = join(dirname(paths.claudeSettings), "projects");
  let dirs: string[];
  try {
    dirs = readdirSync(projects);
  } catch {
    return null;
  }
  for (const d of dirs) {
    const p = join(projects, d, `${id}.jsonl`);
    try {
      if (!statSync(p).isFile()) continue;
    } catch {
      continue;
    }
    return { sessionId: id, transcriptPath: p, cwd: claudeCwd(p), tool: "claude-code" };
  }
  return null;
}

/** 1行目の session_meta に作業フォルダがある */
function codexCwd(path: string): string | null {
  try {
    const first = readFileSync(path, "utf8").split("\n", 1)[0] ?? "";
    const cwd = (JSON.parse(first) as { payload?: { cwd?: unknown } }).payload?.cwd;
    return typeof cwd === "string" ? cwd : null;
  } catch {
    return null;
  }
}

/** 各行に作業フォルダ（cwd）がある。最初に見つかったものを使う */
function claudeCwd(path: string): string | null {
  try {
    for (const line of readFileSync(path, "utf8").split("\n")) {
      if (!line.includes('"cwd"')) continue;
      const cwd = (JSON.parse(line) as { cwd?: unknown }).cwd;
      if (typeof cwd === "string") return cwd;
    }
  } catch {
    // 読めなければ作業フォルダなしで送る
  }
  return null;
}
