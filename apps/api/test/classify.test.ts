import { afterEach, describe, expect, it, vi } from "vitest";
import { all, first, run } from "../src/db.ts";
import { linkTask } from "../src/estimate/link.ts";
import { encrypt } from "../src/lib/crypto.ts";
import { seedProject, testEnv, testPrivateKeyPem } from "./helpers.ts";

afterEach(() => vi.restoreAllMocks());

const NOW = "2026-10-08T00:00:00.000Z";

async function setup(answers: Record<string, unknown>) {
  const { env: base } = testEnv();
  const env = { ...base, GITHUB_APP_PRIVATE_KEY: await testPrivateKeyPem(), TYPESAFE_API_KEY: "ts-test", ESTIMATES: "on" };
  const p = await seedProject(env);
  const v = `vc-${p.id}`;
  await run(env.DB, "INSERT INTO wbs_versions (id, project_id, created_at, docs_count, docs_bytes, open_issues_count, model_id, prompt_version, status) VALUES (?, ?, '2026-10-01T00:00:00Z', 1, 1, 0, 'm', 'p', 'ok')", v, p.id);
  await run(env.DB, "INSERT INTO wbs_features (id, wbs_version_id, project_id, ordinal, name_enc) VALUES (?, ?, ?, 1, ?)", `${v}-1`, v, p.id, await encrypt(env.ENCRYPTION_KEY, "ログイン機能"));
  const jev: Record<string, unknown>[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/access_tokens")) return Response.json({ token: "ghs_x", expires_at: "2099-01-01T00:00:00Z" });
    if (url === "https://api.typesafe.ai/v1/systemone") {
      jev.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return Response.json({ model: "jev-1.13.0", answers: { feature: { choice: `${v}-1`, confidence: 0.9 }, ...answers }, usage: { input_tokens: 400 } });
    }
    if (/\/issues\/\d+$/.test(url)) return Response.json({ title: "ログインできない", body: "パスワードを入れてもエラーになる" });
    return new Response("not found", { status: 404 });
  });
  const issue = (n: number, taskType: string | null, domain: string | null) =>
    run(
      env.DB,
      "INSERT INTO issues (project_id, number, github_issue_id, state, task_type, domain, taxonomy_version, opened_at, updated_at) VALUES (?, ?, ?, 'open', ?, ?, ?, ?, ?)",
      p.id, n, 9000 + n, taskType, domain, domain === null ? null : "2026-10-06.1", NOW, NOW,
    );
  return { env, p, jev, issue };
}

describe("classification of Issues and PRs (rules first, Jev for the gray zone)", () => {
  it("asks Jev for type and domain in the same call, and fills only what the rules could not decide", async () => {
    const { env, p, jev, issue } = await setup({ task_type: { choice: "bug", confidence: 0.92 }, domain: { choice: "auth", confidence: 0.88 } });
    await issue(1, null, null); // ルールで決まらなかった
    await issue(2, "feature", "ui"); // ルールで決まった
    await linkTask(env, p.id, "issue", 1, NOW);
    await linkTask(env, p.id, "issue", 2, NOW);
    expect(Object.keys((jev[0]?.["questions"] ?? {}) as object).sort()).toEqual(["domain", "feature", "task_type"]);

    expect(await first(env.DB, "SELECT task_type, domain, classified_by FROM issues WHERE project_id = ? AND number = 1", p.id)).toEqual({ task_type: "bug", domain: "auth", classified_by: "jev" });
    // ルールの値は変えない（比べるために、Jev の判定は別に残す）
    expect(await first(env.DB, "SELECT task_type, domain, classified_by FROM issues WHERE project_id = ? AND number = 2", p.id)).toEqual({ task_type: "feature", domain: "ui", classified_by: null });
    expect(await all(env.DB, "SELECT number, source, task_type, domain FROM task_classifications WHERE project_id = ? ORDER BY number, source", p.id)).toEqual([
      { number: 1, source: "jev", task_type: "bug", domain: "auth" },
      { number: 1, source: "rule", task_type: null, domain: null },
      { number: 2, source: "jev", task_type: "bug", domain: "auth" },
      { number: 2, source: "rule", task_type: "feature", domain: "ui" },
    ]);
  });

  it("does not fill with low-confidence or unknown answers", async () => {
    const { env, p, issue } = await setup({ task_type: { choice: "bug", confidence: 0.3 }, domain: { choice: "made-up", confidence: 0.99 } });
    await issue(3, null, "unclassified");
    await linkTask(env, p.id, "issue", 3, NOW);
    expect(await first(env.DB, "SELECT task_type, domain, classified_by FROM issues WHERE project_id = ? AND number = 3", p.id)).toEqual({ task_type: null, domain: "unclassified", classified_by: null });
  });
});

describe("classification stats for the operator", () => {
  it("measures agreement between rules and Jev only where both answered", async () => {
    const { classificationStats } = await import("../src/estimate/research-data.ts");
    const row = (n: number, source: string, task_type: string | null, domain: string | null) => ({ project_id: "p", kind: "issue", number: n, source, task_type, domain });
    const s = classificationStats(
      [row(1, "rule", "bug", "auth"), row(1, "jev", "bug", "ui"), row(2, "rule", null, null), row(2, "jev", "feature", "api"), row(3, "rule", "docs", "docs"), row(3, "jev", "docs", "docs")],
      1,
      [
        { task_type: "feature", agent_domain: "auth", wbs_domain: "auth" },
        { task_type: "feature", agent_domain: "ui", wbs_domain: "api" },
      ],
    );
    expect(s.fields[0]).toEqual({ field: "task_type", items: 3, ruleDecided: 2, jevAnswered: 3, bothDecided: 2, agree: 2 });
    expect(s.fields[1]).toEqual({ field: "domain", items: 3, ruleDecided: 2, jevAnswered: 3, bothDecided: 2, agree: 1 });
    expect(s.agent).toEqual({ reports: 2, domainCompared: 2, domainAgree: 1, taskTypes: [{ taskType: "feature", n: 2 }] });
  });
});
