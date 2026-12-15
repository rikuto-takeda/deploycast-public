import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ingestRequestSchema, promptIntentRequestSchema } from "@deploycast/shared";
import { beforeEach, describe, expect, it } from "vitest";
import { writeCredentials } from "../src/credentials.ts";
import { runHook } from "../src/hook.ts";
import type { Paths } from "../src/paths.ts";
import { readConfig, writeConfig } from "../src/prompt-intents.ts";
import { tempDir, tempPaths } from "./helpers.ts";

interface Request {
  path: string;
  body: unknown;
}

function server(status: (path: string) => number = () => 202) {
  const requests: Request[] = [];
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    requests.push({ path, body: JSON.parse(String(init?.body)) });
    return new Response(null, { status: status(path) });
  }) as typeof globalThis.fetch;
  return { requests, fetch };
}

let paths: Paths;
let repo: string;
let clock: number;

function git(...args: string[]) {
  execFileSync("git", args, { cwd: repo, stdio: "ignore" });
}

beforeEach(() => {
  paths = tempPaths();
  writeCredentials(paths.credentials, { apiKey: "dc_test", repoKey: "k", apiUrl: "http://localhost:8787" });
  repo = tempDir("deploycast-repo-");
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(repo, "a.txt"), "one\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  clock = Date.parse("2026-10-08T10:00:00Z");
});

async function hook(event: string, extra: Record<string, unknown> = {}, s?: ReturnType<typeof server>) {
  clock += 60_000;
  await runHook(event, JSON.stringify({ session_id: "sess-p", cwd: repo, ...extra }), {
    paths,
    now: () => new Date(clock),
    ...(s ? { fetch: s.fetch } : {}),
  });
}

const queued = () => readdirSync(paths.stateDir).filter((f) => f.endsWith(".prompts.jsonl"));

describe("choosing and sending rework candidates (ADR 0015)", () => {
  it("sends only candidate prompts, masked and cut, to their own endpoint, and only the check in the snapshot", async () => {
    const s = server();
    await hook("SessionStart", { model: "claude-opus-5-5" });
    await hook("UserPromptSubmit", { prompt: "ログイン画面を作って SECRET-NEW-FEATURE" }); // ターン0：新規
    await hook("Stop", {}, s);
    writeFileSync(join(repo, "a.txt"), "two\n"); // AI が変えた（まだコミットしていない）
    await hook("UserPromptSubmit", { prompt: `ボタンが動かない。直して key=sk-abcdefghijklmnopqrstuvwx mail me@example.com ${"あ".repeat(2000)}` }); // ターン1：キーワード
    await hook("Stop", {}, s);
    await hook("UserPromptSubmit", { prompt: "ボタンの色を青にして" }); // ターン2：同じ作業（ブランチ・HEAD が同じで変更が残っている）
    await hook("Stop", {}, s);
    git("commit", "-qam", "done");
    await hook("UserPromptSubmit", { prompt: "次は設定画面を作って" }); // ターン3：コミットの後なので新規
    await hook("Stop", {}, s);

    const intents = s.requests.filter((r) => r.path === "/v1/prompt-intents").map((r) => promptIntentRequestSchema.parse(r.body));
    const items = intents.flatMap((r) => r.items);
    expect(items.map((i) => [i.turnIndex, i.trigger])).toEqual([
      [1, "keyword"],
      [2, "same_work"],
    ]);
    expect(intents[0]?.sessionId).toBe("sess-p");
    const first = items[0]?.text ?? "";
    expect(Array.from(first)).toHaveLength(1_000);
    expect(first).not.toContain("sk-abcdefghijklmnopqrstuvwx");
    expect(first).not.toContain("me@example.com");
    expect(first).toContain("[伏せ字]");
    expect(JSON.stringify(s.requests)).not.toContain("SECRET-NEW-FEATURE");

    const ingests = s.requests.filter((r) => r.path === "/v1/ingest");
    const snap = ingestRequestSchema.parse(ingests.at(-1)?.body).sessions[0];
    expect(snap?.turns.map((t) => t.promptCheck)).toEqual(["none", "keyword", "same_work", "none"]);
    // スナップショットには文章を入れない。PC の中のイベントログにも書かない
    const snapshots = JSON.stringify(ingests.map((r) => r.body));
    for (const secret of ["動かない", "青", "ログイン"]) expect(snapshots).not.toContain(secret);
    const events = readFileSync(join(paths.stateDir, "sess-p.events.jsonl"), "utf8");
    for (const secret of ["動かない", "青", "ログイン"]) expect(events).not.toContain(secret);
    expect(queued()).toEqual([]);
  });

  it("shifts the prompt number by the turns counted from the conversation log (ADR 0034)", async () => {
    const s = server();
    const transcript = join(tempDir(), "sess-p.jsonl");
    writeFileSync(
      transcript,
      `${JSON.stringify({ type: "user", timestamp: "2026-10-08T08:00:00Z", promptId: "old", origin: { kind: "human" }, message: { content: "SECRET" } })}\n`,
    );
    await hook("UserPromptSubmit", { prompt: "ボタンが動かない。直して", transcript_path: transcript }); // hooks のターン0 → 送るときは1
    await hook("Stop", { transcript_path: transcript }, s);
    const items = s.requests.filter((r) => r.path === "/v1/prompt-intents").flatMap((r) => promptIntentRequestSchema.parse(r.body).items);
    expect(items.map((i) => [i.turnIndex, i.trigger])).toEqual([[1, "keyword"]]);
    const snap = ingestRequestSchema.parse(s.requests.filter((r) => r.path === "/v1/ingest").at(-1)?.body).sessions[0];
    expect(snap?.turns.map((t) => [t.index, t.source, t.promptCheck])).toEqual([
      [0, "transcript", undefined],
      [1, "hooks", "keyword"],
    ]);
  });

  it("keeps candidates when the server has not stored the session yet, and sends them on a later hook", async () => {
    let ready = false;
    const s = server((path) => (path === "/v1/prompt-intents" && !ready ? 409 : 202));
    await hook("SessionStart");
    await hook("UserPromptSubmit", { prompt: "エラーが出る" });
    await hook("Stop", {}, s);
    expect(queued()).toHaveLength(1);
    ready = true;
    await hook("Stop", {}, s);
    expect(queued()).toEqual([]);
    expect(s.requests.filter((r) => r.path === "/v1/prompt-intents")).toHaveLength(2);
  });

  it("records the check but sends nothing when prompt-text is off", async () => {
    writeConfig(paths, { promptText: false, autoUpdate: true });
    expect(readConfig(paths).promptText).toBe(false);
    const s = server();
    await hook("SessionStart");
    await hook("UserPromptSubmit", { prompt: "違う、修正して" });
    await hook("Stop", {}, s);
    expect(s.requests.filter((r) => r.path === "/v1/prompt-intents")).toEqual([]);
    expect(existsSync(paths.stateDir) ? queued() : []).toEqual([]);
    const snap = ingestRequestSchema.parse(s.requests.at(-1)?.body).sessions[0];
    expect(snap?.turns[0]?.promptCheck).toBe("not_sent");
  });

  it("counts AI self-corrections: a tool call right after a failed one", async () => {
    const s = server();
    await hook("SessionStart");
    await hook("UserPromptSubmit", { prompt: "テストを書いて" });
    await hook("PreToolUse");
    await hook("PostToolUseFailure"); // 失敗
    await hook("PreToolUse"); // 続けて直そうとした：1
    await hook("PostToolUse");
    await hook("PreToolUse");
    await hook("PostToolUseFailure"); // 失敗したまま終わった：数えない
    await hook("Stop", {}, s);
    const snap = ingestRequestSchema.parse(s.requests.at(-1)?.body).sessions[0];
    expect(snap?.turns[0]).toMatchObject({ selfCorrections: 1, toolErrors: 2 });
  });
});
