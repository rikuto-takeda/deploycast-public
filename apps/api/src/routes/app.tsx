/**
 * ログイン後の画面（本番）。docs/plans/phase-2.md の「画面」。
 * - トップ（/）：ログインしていれば、最後に見ていたリポジトリの概要へ移動する
 * - /p/:id 以下：サイドバーで 概要・タスク・コストと進み具合・モデル を切り替える
 * - /repos・/settings：サイドバーの下段
 * 見られるのは、GitHub 上でそのリポジトリにアクセスできるユーザーだけ。
 */
import { type Context, Hono } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import type { Child } from "hono/jsx";
import { PLAN_CHOICES } from "@deploycast/shared";
import { usesOldCli } from "../domain/cli-update.ts";
import { all, first, run } from "../db.ts";
import { latestDetectedPlans, listRegistrations, loadSavings, SUBSCRIPTION_TOOLS } from "../domain/savings.ts";
import { aggregate } from "../domain/aggregate.ts";
import { accessibleProject, computeDashboard, loadAggregateInput, type ProjectRow, userProjectRows, withTitles } from "../domain/dashboard-data.ts";
import { ensureBaseline } from "../domain/evm.ts";
import { githubLogins, installUrl, selectTargetUrl, listUserAccessibleRepos, listUserInstallations } from "../github/client.ts";
import { connectedDevices, repoChoices, saveRepoChoices, userAccessToken } from "../domain/access.ts";
import { timingSafeEqual } from "../lib/crypto.ts";
import { CHOOSE_REPOS, CONNECT_PC, DASHBOARD } from "../lib/paths.ts";
import { nowIso } from "../lib/time.ts";
import { type CurrentUser, currentUser } from "../lib/web-session.ts";
import { accountCss, ChooseReposPage, chooseCss, ConnectPcPage, connectCss, ReposPage, SettingsPage, type SubscriptionSettings } from "../views/account-pages.tsx";
import { adminCss } from "../views/admin-pages.tsx";
import { createShareLink, listShareLinks, revokeShareLink } from "../domain/share.ts";
import { getNotifySettings, prCommentEnabled, saveNotifySettings, sendTestSummary, setPrComment } from "../domain/notify.ts";
import { SharePage, shareCss } from "../views/share-pages.tsx";
import { ADMIN_HOME, isAdmin } from "../lib/admin.ts";
import { parseCurrencyCode, parseHiddenProjects, userFormat } from "../domain/user-settings.ts";
import { type CurrencyPref, type MoneyFormat, moneyFormat } from "../views/format.ts";
import { LandingPage } from "../views/landing.tsx";
import { githubAvatarUrl, type HeaderAccount, Layout } from "../views/layout.tsx";
import { ProgressPage, progressCss } from "../views/progress-page.tsx";
import { type CompareView, ModelsPage, OverviewPage, pageCss, TasksPage, type TeamCoverage } from "../views/project-pages.tsx";
import { projectCoverage } from "../estimate/coverage.ts";
import type { DashboardData } from "../domain/dashboard-types.ts";
import { compareModels, crowdEstimate } from "../domain/model-compare.ts";
import { hasPaidFeatures } from "../domain/plan.ts";
import { type Section, Shell } from "../views/shell.tsx";

export const app = new Hono<{ Bindings: Env }>();

type Ctx = Context<{ Bindings: Env }>;

const LAST_PROJECT = "dc_last_project";

// 表示設定 ---------------------------------------------------------------------

export { parseCurrencyCode, parseHiddenProjects, userFormat };

async function userSettingsRaw(env: Env, userId: string): Promise<string | null> {
  return (await first<{ settings: string }>(env.DB, "SELECT settings FROM users WHERE id = ?", userId))?.settings ?? null;
}

/** サイドバーに出すリポジトリ：最後に見ていたもの（見られなくなっていれば最初のもの） */
export async function lastProject(c: Ctx, user: CurrentUser): Promise<ProjectRow | null> {
  const id = getCookie(c, LAST_PROJECT);
  const last = id === undefined ? null : await accessibleProject(c.env.DB, user.id, id);
  return last ?? (await userProjectRows(c.env.DB, user.id))[0] ?? null;
}

const sidebarRepo = (p: ProjectRow) => ({ fullName: p.full_name, basePath: `/p/${p.id}`, toggleAction: `/repos/${p.id}/sidebar` });
const PROJECT_SECTIONS: readonly Section[] = ["overview", "tasks", "progress", "models"];

export async function page(c: Ctx, user: CurrentUser, args: { title: string; section: Section; project: ProjectRow | null; body: Child }) {
  const [projects, raw] = await Promise.all([userProjectRows(c.env.DB, user.id), userSettingsRaw(c.env, user.id)]);
  const hidden = new Set(parseHiddenProjects(raw));
  return c.html(
    <Shell
      title={args.title}
      section={args.section}
      repos={projects.filter((p) => !hidden.has(p.id)).map(sidebarRepo)}
      hiddenRepos={projects.filter((p) => hidden.has(p.id)).map(sidebarRepo)}
      current={args.project === null ? null : sidebarRepo(args.project)}
      tabs={PROJECT_SECTIONS.includes(args.section) || args.section === "admin"}
      account={headerAccount(user)}
      backPath={new URL(c.req.url).pathname}
      csrf={user.csrf}
      chooseReposPath={CHOOSE_REPOS}
      reposPath="/repos"
      settingsPath="/settings"
      adminPath={isAdmin(c.env, user) ? ADMIN_HOME : undefined}
    >
      <style dangerouslySetInnerHTML={{ __html: pageCss + progressCss + accountCss + chooseCss + connectCss + adminCss + shareCss }} />
      {args.body}
    </Shell>,
  );
}

function headerAccount(user: CurrentUser): HeaderAccount {
  return { login: user.githubLogin, avatarUrl: githubAvatarUrl(user.githubLogin), settingsPath: "/settings", logoutAction: "/logout" };
}

/** 戻り先は同じサイトのパスだけ（外部への転送に使わせない） */
function safeBack(v: unknown): string {
  return typeof v === "string" && v.startsWith("/") && !v.startsWith("//") && !v.includes("\\") ? v : "/repos";
}

function loginRedirect(c: Ctx) {
  const next = new URL(c.req.url);
  return c.redirect(`/login?next=${encodeURIComponent(next.pathname + next.search)}`);
}

// トップ ----------------------------------------------------------------------

/** トップ：DeployCast の説明。ログインしていてもいなくても見られる */
app.get("/", async (c) => {
  const user = await currentUser(c);
  return c.html(
    <LandingPage
      account={user === null ? null : { ...headerAccount(user), dashboardPath: DASHBOARD }}
      dashboardPath={DASHBOARD}
      loginPath={`/login?next=${encodeURIComponent(DASHBOARD)}`}
    />,
  );
});

/** ダッシュボードの入口：最後に見ていたリポジトリの概要へ移動する。ログイン後はここに来る */
app.get(DASHBOARD, async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const project = await lastProject(c, user);
  if (project !== null) return c.redirect(`/p/${project.id}`);
  // リポジトリがまだない：記録するリポジトリを選ぶページへ（App がまだなら、そこで GitHub へ案内する）
  return c.redirect(CHOOSE_REPOS);
});

// リポジトリの画面 ----------------------------------------------------------------

type ProjectView = "overview" | "tasks" | "progress" | "models";

async function projectPage(c: Ctx, view: ProjectView) {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const project = await accessibleProject(c.env.DB, user.id, c.req.param("id") ?? "");
  if (project === null) return c.notFound();
  setCookie(c, LAST_PROJECT, project.id, { path: "/", httpOnly: true, sameSite: "Lax", maxAge: 365 * 86400, secure: new URL(c.req.url).protocol === "https:" });

  const [f, base] = await Promise.all([userFormat(c.env, user.id), computeDashboard(c.env.DB, project, nowIso(), c.env.ENCRYPTION_KEY)]);
  // タイトルが要る画面だけ GitHub に問い合わせる
  const d = view === "tasks" || view === "overview" ? await withTitles(c.env, project, base) : base;
  const base_ = `/p/${project.id}`;
  const views: Record<ProjectView, { title: string; body: Child }> = {
    overview: {
      title: "概要",
      body: (
        <OverviewPage
          d={d}
          f={f}
          tasksPath={`${base_}/tasks`}
          sharePath={`${base_}/share`}
          team={view === "overview" ? await teamCoverage(c, project) : null}
          savings={view === "overview" ? { s: await loadSavings(c.env, user.id), settingsPath: "/settings#sub-h" } : undefined}
          cliUpdate={view === "overview" ? await usesOldCli(c.env.DB, user.id, nowIso()) : undefined}
          deadlineForm={{ action: `${base_}/deadline`, csrf: user.csrf }}
        />
      ),
    },
    tasks: {
      title: "タスク",
      body: (
        <TasksPage
          d={d}
          f={f}
          csrf={user.csrf}
          stateAction={(id) => `${base_}/features/${id}/state`}
          bulkAction={`${base_}/features/bulk-state`}
          bulkDone={bulkNotice(c.req.query("bulk"), c.req.query("n"))}
        />
      ),
    },
    progress: {
      title: "コストと進み具合",
      body: <ProgressPage d={d} f={f} hourly={view === "progress" ? await hourlyUsd(c.env.DB, user.id, f.pref.jpyPerUsd) : null} settingsPath="/settings" />,
    },
    models: { title: "モデル", body: <ModelsPage rows={d.models} f={f} compare={view === "models" ? await compareView(c.env, user.id, project.id, d) : undefined} /> },
  };
  return page(c, user, { ...views[view], section: view, project });
}

/** 見ている人の時給（マイクロドル／時）。人の時間を金額にするのに使う（ADR 0024）。なければ null */
async function hourlyUsd(db: D1Database, userId: string, jpyPerUsd: number): Promise<{ usdMicroPerHour: number } | null> {
  const r = await first<{ rate_micro: number; currency: string }>(db, "SELECT rate_micro, currency FROM hourly_rates WHERE user_id = ? ORDER BY entered_at DESC LIMIT 1", userId);
  if (r === null || r.rate_micro <= 0) return null;
  return { usdMicroPerHour: r.currency === "JPY" ? Math.round(r.rate_micro / jpyPerUsd) : r.rate_micro };
}

/** 記録の抜け（ADR 0021）。記録していない人がいなければ出さない */
async function teamCoverage(c: Ctx, project: ProjectRow): Promise<TeamCoverage | null> {
  const since = new Date(Date.now() - 90 * 86400_000).toISOString();
  const cov = await projectCoverage(c.env.DB, project.id, since);
  if (cov.unrecorded.length === 0) return null;
  const logins = await githubLogins(c.env, project.installation_id, cov.unrecorded);
  const url = new URL(c.env.PUBLIC_URL).origin;
  return {
    authors: cov.authors.length,
    missingCount: cov.unrecorded.length,
    missing: cov.unrecorded.flatMap((id) => logins.get(id) ?? []).sort((a, b) => a.localeCompare(b)),
    invite: `${project.full_name} の AI 開発のコストを、DeployCast で記録しています。${url} に GitHub でログインし、画面の案内どおりに PC をつないでください（コマンドを1回実行するだけで、数分で終わります）。`,
  };
}

/** モデル別の比較予測（有料。§8）。今は課金をしないので、有料機能を使えない人には何も出さない（ADR 0018） */
async function compareView(env: Env, userId: string, projectId: string, d: DashboardData): Promise<CompareView | undefined> {
  if (!(await hasPaidFeatures(env, userId))) return undefined;
  const now = nowIso();
  const rows = d.remainingTokens === null ? null : await compareModels(env.DB, projectId, d.remainingTokens, now);
  const crowd = env.SHOW_CROWD_ESTIMATE === "on" ? await crowdEstimate(env.DB, projectId, d.tasks.filter((t) => t.state !== "done").map((t) => t.id)) : undefined;
  return { locked: false, rows, ...(crowd === undefined ? {} : { crowd }) };
}

app.get("/p/:id", (c) => projectPage(c, "overview"));
app.get("/p/:id/tasks", (c) => projectPage(c, "tasks"));
app.get("/p/:id/progress", (c) => projectPage(c, "progress"));
app.get("/p/:id/models", (c) => projectPage(c, "models"));

// 共有リンク（要件定義書 §4.4） ------------------------------------------------------

app.get("/p/:id/share", async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const project = await accessibleProject(c.env.DB, user.id, c.req.param("id") ?? "");
  if (project === null) return c.notFound();
  const [links, prComment] = await Promise.all([listShareLinks(c.env, project.id), prCommentEnabled(c.env.DB, project.id)]);
  c.header("cache-control", "no-store");
  return page(c, user, {
    title: "共有リンク",
    section: "overview",
    project,
    body: (
      <SharePage
        fullName={project.full_name}
        links={links}
        baseUrl={new URL(c.req.url).origin}
        createAction={`/p/${project.id}/share`}
        revokeAction={(id) => `/p/${project.id}/share/${id}/revoke`}
        csrf={user.csrf}
        created={c.req.query("created") === "1"}
        full={c.req.query("full") === "1"}
        prComment={{ on: prComment, action: `/p/${project.id}/pr-comment` }}
      />
    ),
  });
});

app.post("/p/:id/share", async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  const project = await accessibleProject(c.env.DB, user.id, c.req.param("id") ?? "");
  if (project === null) return c.notFound();
  const token = await createShareLink(c.env, project.id, user.id, form["hide_cost"] === "1", nowIso());
  return c.redirect(`/p/${project.id}/share?${token === null ? "full" : "created"}=1`, 303);
});

app.post("/p/:id/share/:lid/revoke", async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  const project = await accessibleProject(c.env.DB, user.id, c.req.param("id") ?? "");
  if (project === null) return c.notFound();
  await revokeShareLink(c.env, project.id, c.req.param("lid") ?? "", nowIso());
  return c.redirect(`/p/${project.id}/share`, 303);
});

/** マージされた PR にコストのコメントを付けるか（フェーズ4。GitHub App に書き込みの権限が要る） */
app.post("/p/:id/pr-comment", async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  const project = await accessibleProject(c.env.DB, user.id, c.req.param("id") ?? "");
  if (project === null) return c.notFound();
  await setPrComment(c.env.DB, project.id, user.id, form["on"] === "1", nowIso());
  return c.redirect(`/p/${project.id}/share#pr-h`, 303);
});

/** タスクボードで機能の状態を直す（ADR 0012 §3）。auto は自動の判定に戻す */
/** まとめて直したあとの知らせ */
function bulkNotice(state: string | undefined, n: string | undefined): { count: number; state: "done" | "auto" } | undefined {
  const count = Number(n);
  if ((state !== "done" && state !== "auto") || !Number.isInteger(count) || count < 0) return undefined;
  return { count, state };
}

/** 選んだ機能の状態をまとめて直す（完了にする／自動の判定に戻す）。1件ずつ直すときと同じく user_state に入れる */
app.post("/p/:id/features/bulk-state", async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const form = await c.req.parseBody({ all: true });
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  const project = await accessibleProject(c.env.DB, user.id, c.req.param("id") ?? "");
  if (project === null) return c.notFound();
  const value = String(form["state"] ?? "");
  if (value !== "done" && value !== "auto") return c.text("bad request", 400);
  const raw = form["ids"];
  const ids = [...new Set((Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).map(String))].slice(0, 1000);
  if (ids.length === 0) return c.redirect(`/p/${project.id}/tasks`, 303);
  const now = nowIso();
  const res = await c.env.DB.prepare(
    `UPDATE wbs_features SET user_state = ?, user_state_at = ?
      WHERE project_id = ? AND removed_at IS NULL AND id IN (SELECT value FROM json_each(?))`,
  )
    .bind(value === "auto" ? null : "done", value === "auto" ? null : now, project.id, JSON.stringify(ids))
    .run();
  return c.redirect(`/p/${project.id}/tasks?bulk=${value}&n=${res.meta.changes ?? 0}`, 303);
});

app.post("/p/:id/features/:fid/state", async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  const project = await accessibleProject(c.env.DB, user.id, c.req.param("id") ?? "");
  if (project === null) return c.notFound();
  const value = String(form["state"] ?? "");
  if (value !== "done" && value !== "doing" && value !== "auto") return c.text("bad request", 400);
  const now = nowIso();
  await run(
    c.env.DB,
    "UPDATE wbs_features SET user_state = ?, user_state_at = ? WHERE id = ? AND project_id = ?",
    value === "auto" ? null : value,
    value === "auto" ? null : now,
    c.req.param("fid") ?? "",
    project.id,
  );
  return c.redirect(`/p/${project.id}/tasks`, 303);
});

/** 納期（任意。ADR 0023）。上書きせずに1行ずつ足す。clear なら消したことを残す */
app.post("/p/:id/deadline", async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  const project = await accessibleProject(c.env.DB, user.id, c.req.param("id") ?? "");
  if (project === null) return c.notFound();
  const clear = String(form["clear"] ?? "") === "1";
  const due = String(form["due"] ?? "");
  if (!clear && !isDate(due)) return c.text("bad request", 400);
  await run(
    c.env.DB,
    "INSERT INTO project_deadlines (project_id, due_on, entered_by, entered_at) VALUES (?, ?, ?, ?)",
    project.id,
    clear ? null : due,
    user.id,
    nowIso(),
  );
  // 納期が変わったら、予定（PV）のベースラインを作り直す（ADR 0024）
  const input = await loadAggregateInput(c.env.DB, project, nowIso());
  await ensureBaseline(c.env.DB, aggregate(input), input.wbsVersionId ?? null, nowIso());
  return c.redirect(`/p/${project.id}`, 303);
});

/** YYYY-MM-DD で、実在する日付か */
function isDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}

// リポジトリ一覧 --------------------------------------------------------------------

app.get("/repos", async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const [f, projects, last, raw] = await Promise.all([
    userFormat(c.env, user.id),
    userProjectRows(c.env.DB, user.id),
    lastProject(c, user),
    userSettingsRaw(c.env, user.id),
  ]);
  const hidden = new Set(parseHiddenProjects(raw));
  const now = nowIso();
  const repos = await Promise.all(
    projects.map(async (p) => {
      const d = await computeDashboard(c.env.DB, p, now);
      const total = d.progress.done + d.progress.open;
      return {
        fullName: p.full_name,
        href: `/p/${p.id}`,
        inSidebar: !hidden.has(p.id),
        sidebarAction: `/repos/${p.id}/sidebar`,
        progress: total === 0 ? null : d.progress.done / total,
        remainingMicro: d.remaining.kind === "ok" ? d.remaining.value.micro : null,
      };
    }),
  );
  return page(c, user, {
    title: "リポジトリ",
    section: "repos",
    project: last,
    body: <ReposPage repos={repos} f={f} addUrl={CHOOSE_REPOS} csrf={user.csrf} />,
  });
});

// 記録するリポジトリを選ぶ（要件定義書 §4.6）---------------------------------------

/**
 * GitHub から一覧を取る。App が入っていなければ null、取れなければ error。
 * limited：GitHub 側で許可するリポジトリを絞っている（ここにないリポジトリを GitHub で足せる）
 */
async function loadChoices(c: Ctx, userId: string): Promise<{ repos: Awaited<ReturnType<typeof repoChoices>> | null; limited?: boolean; autoAdd?: boolean; error?: boolean }> {
  try {
    const token = await userAccessToken(c.env, userId);
    if (token === null) return { repos: null };
    const installations = await listUserInstallations(token);
    const repos = await listUserAccessibleRepos(token, installations);
    if (repos.length === 0 && installations.length === 0) return { repos: null };
    return { repos: await repoChoices(c.env.DB, repos), limited: installations.some((i) => !i.allRepos), autoAdd: installations.some((i) => i.allRepos) };
  } catch (err) {
    console.error("list repos failed", err instanceof Error ? err.message : err);
    return { repos: null, error: true };
  }
}

/** 共有のリポジトリの持ち主に、App を入れてもらう頼みの文面 */
function ownerRequest(env: Env): string {
  return `AI 開発のコストを記録する DeployCast（${new URL(env.PUBLIC_URL).origin}）を使いたいので、このリポジトリに DeployCast の GitHub App を入れてもらえますか？ 次のページの「Install」から入れられます（読むのは Issue・PR の動きと数値だけで、ソースコードは読みません）。 ${installUrl(env)}`;
}

app.get(CHOOSE_REPOS, async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const [choices, projects] = await Promise.all([loadChoices(c, user.id), userProjectRows(c.env.DB, user.id)]);
  const message = choices.error === true
    ? "GitHub からリポジトリの一覧を取れませんでした。少し待ってから、開き直してください。"
    : c.req.query("saved") === "none"
      ? "どのリポジトリも記録していません。"
      : undefined;
  const body = (
    <ChooseReposPage
      repos={choices.repos}
      limited={choices.limited === true}
      autoAdd={choices.autoAdd === true}
      selfLogin={user.githubLogin}
      ownerRequest={ownerRequest(c.env)}
      orgInstallUrl={selectTargetUrl(c.env)}
      action={CHOOSE_REPOS}
      installUrl={installUrl(c.env)}
      csrf={user.csrf}
      message={message}
    />
  );
  // はじめて（まだリポジトリがない）は、サイドバーなしで選ぶことだけに集中してもらう
  if (projects.length === 0) {
    return c.html(
      <Layout title="記録するリポジトリ" css={chooseCss + connectCss} account={headerAccount(user)}>
        {body}
      </Layout>,
    );
  }
  return page(c, user, { title: "記録するリポジトリ", section: "repos", project: await lastProject(c, user), body });
});

app.post(CHOOSE_REPOS, async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const form = await c.req.parseBody({ all: true });
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  const selected = new Set(
    [form["repo"] ?? []]
      .flat()
      .map((v) => Number(v))
      .filter((n) => Number.isSafeInteger(n) && n > 0),
  );
  const token = await userAccessToken(c.env, user.id);
  if (token === null) return c.redirect(CHOOSE_REPOS);
  const { chosen } = await saveRepoChoices(c.env, user.id, token, selected, nowIso());
  if (chosen === 0) return c.redirect(`${CHOOSE_REPOS}?saved=none`);
  // まだ PC をつないでいなければ、ダッシュボードの前に、ターミナルで実行するコマンドを案内する
  return c.redirect((await connectedDevices(c.env.DB, user.id)) === 0 ? CONNECT_PC : DASHBOARD);
});


/** PC のつなぎ方（Mac・Windows） */
app.get(CONNECT_PC, async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const [devices, projects] = await Promise.all([connectedDevices(c.env.DB, user.id), userProjectRows(c.env.DB, user.id)]);
  const body = <ConnectPcPage devices={devices} nextPath={DASHBOARD} />;
  if (projects.length === 0 || devices === 0) {
    return c.html(
      <Layout title="PC をつなぐ" css={connectCss} account={headerAccount(user)}>
        {body}
      </Layout>,
    );
  }
  return page(c, user, { title: "PC をつなぐ", section: "settings", project: await lastProject(c, user), body });
});

/** サイドバーへの表示・非表示（show=1 で表示）。記録は消さない */
app.post("/repos/:id/sidebar", async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  const project = await accessibleProject(c.env.DB, user.id, c.req.param("id"));
  if (project === null) return c.notFound();
  const hidden = new Set(parseHiddenProjects(await userSettingsRaw(c.env, user.id)));
  if (form["show"] === "1") hidden.delete(project.id);
  else hidden.add(project.id);
  await run(c.env.DB, "UPDATE users SET settings = json_set(settings, '$.hiddenProjects', json(?)) WHERE id = ?", JSON.stringify([...hidden]), user.id);
  // サイドバーから操作したときは、元の画面に戻る
  return c.redirect(safeBack(form["back"]));
});

// 設定 ----------------------------------------------------------------------

app.get("/settings", async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const [f, last, rate, devices, notify, subscription] = await Promise.all([
    userFormat(c.env, user.id),
    lastProject(c, user),
    first<{ rate_micro: number; currency: string }>(c.env.DB, "SELECT rate_micro, currency FROM hourly_rates WHERE user_id = ? ORDER BY entered_at DESC LIMIT 1", user.id),
    c.env.DB.prepare(
      "SELECT id, device_name, last_used_at FROM api_keys WHERE user_id = ? AND revoked_at IS NULL AND scope = 'ingest' ORDER BY created_at DESC",
    )
      .bind(user.id)
      .all<{ id: string; device_name: string; last_used_at: string | null }>(),
    getNotifySettings(c.env, user.id),
    subscriptionSettings(c.env.DB, user.id),
  ]);
  return page(c, user, {
    title: "設定",
    section: "settings",
    project: last,
    body: (
      <SettingsPage
        f={f}
        action="/settings"
        devicesAction="/settings/devices"
        csrf={user.csrf}
        saved={c.req.query("saved") === "1"}
        hourlyRate={rate === null || rate.rate_micro <= 0 ? null : { amount: rate.rate_micro / 1_000_000, currency: rate.currency === "USD" ? "USD" : "JPY" }}
        hourlyAction="/settings/hourly-rate"
        hourlySaved={c.req.query("saved") === "rate"}
        githubLogin={user.githubLogin}
        subscription={{ ...subscription, message: subscriptionMessage(c.req.query("saved"), c.req.query("error")) }}
        adminUsagePath={isAdmin(c.env, user) ? ADMIN_HOME : undefined}
        notify={{
          ...notify,
          action: "/settings/notify",
          testAction: "/settings/notify/test",
          message: NOTIFY_MESSAGES[c.req.query("notify") ?? ""],
        }}
        devices={devices.results.map((d) => ({ id: d.id, name: d.device_name, lastUsedAt: d.last_used_at }))}
      />
    ),
  });
});

const NOTIFY_MESSAGES: Record<string, string> = {
  saved: "保存しました。",
  invalid: "Slack の Incoming Webhook の URL（https://hooks.slack.com/services/...）を入れてください。",
  sent: "テスト送信しました。Slack を確認してください。",
  failed: "送れませんでした。URL が正しいか確認してください。",
};

/** 週次サマリーの設定（フェーズ4） */
app.post("/settings/notify", async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  const url = String(form["slack_url"] ?? "").trim();
  const r = await saveNotifySettings(c.env, user.id, { slackUrl: form["remove"] === "1" ? "" : url === "" ? null : url, weekly: form["weekly"] === "1" }, nowIso());
  return c.redirect(`/settings?notify=${r === "ok" ? "saved" : "invalid"}#notify-h`, 303);
});

app.post("/settings/notify/test", async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  const r = await sendTestSummary(c.env, user.id, nowIso());
  return c.redirect(`/settings?notify=${r === "sent" ? "sent" : "failed"}#notify-h`, 303);
});

app.post("/settings", async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  const code = form["currency"] === "JPY" ? "JPY" : "USD";
  await run(c.env.DB, "UPDATE users SET settings = json_remove(json_set(settings, '$.currency', ?), '$.jpyPerUsd') WHERE id = ?", code, user.id);
  return c.redirect("/settings?saved=1");
});

/**
 * 時給（任意入力。ADR 0010 §2）。変更の履歴を残すため、上書きせず1行ずつ足す。空にすると「入力なし」（0）を記録する
 */
/** サブスクの料金の設定（ADR 0022・0026）。登録したもの（複数）と、PC から自動で読み取ったプラン */
async function subscriptionSettings(db: D1Database, userId: string): Promise<Omit<SubscriptionSettings, "message">> {
  const [rows, detected] = await Promise.all([listRegistrations(db, userId), latestDetectedPlans(db, userId)]);
  return {
    detected: SUBSCRIPTION_TOOLS.map((tool) => ({ tool, plan: detected[tool] ?? null })),
    items: rows.flatMap((r) =>
      r.service === "claude" || r.service === "chatgpt"
        ? [
            {
              id: r.id,
              service: r.service,
              plan: r.plan,
              custom: r.plan === "custom" && r.monthly_amount !== null ? { amount: r.monthly_amount / 1_000_000, currency: r.currency === "USD" ? ("USD" as const) : ("JPY" as const) } : null,
              startMonth: r.start_month,
              endMonth: r.end_month,
            },
          ]
        : [],
    ),
    addAction: "/settings/subscriptions",
    itemAction: (id, op) => `/settings/subscriptions/${id}/${op}`,
  };
}

function subscriptionMessage(saved: string | undefined, error: string | undefined): SubscriptionSettings["message"] {
  if (error === "subscription") return "error";
  if (saved === "subscription" || saved === "subscription-ended" || saved === "subscription-deleted")
    return saved === "subscription" ? "saved" : saved === "subscription-ended" ? "ended" : "deleted";
  return undefined;
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** サブスクを1件追加する（ADR 0026）。plan は「サービス:プラン」（例：claude:claude_max_5x、chatgpt:custom） */
app.post("/settings/subscriptions", async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  const [service, plan] = String(form["plan"] ?? "").split(":");
  if ((service !== "claude" && service !== "chatgpt") || plan === undefined) return c.text("bad request", 400);
  const allowed = plan === "custom" || (PLAN_CHOICES[service === "claude" ? "claude-code" : "codex"] as readonly string[]).includes(plan);
  if (!allowed) return c.text("bad request", 400);
  let amount: number | null = null;
  let currency: string | null = null;
  if (plan === "custom") {
    const raw = String(form["amount"] ?? "").trim();
    const v = Number(raw);
    if (raw === "" || !Number.isFinite(v) || v < 0 || v > 10_000_000) return c.redirect("/settings?error=subscription#sub-h", 303);
    amount = Math.round(v * 1_000_000);
    currency = form["currency"] === "USD" ? "USD" : "JPY";
  }
  const start = String(form["start"] ?? "").trim();
  if (start !== "" && !MONTH_RE.test(start)) return c.text("bad request", 400);
  await run(
    c.env.DB,
    "INSERT INTO user_subscriptions (user_id, service, plan, monthly_amount, currency, start_month, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    user.id,
    service,
    plan,
    amount,
    currency,
    start === "" ? null : start,
    nowIso(),
  );
  return c.redirect("/settings?saved=subscription#sub-h", 303);
});

/** 解約した（今月までは数える）／登録の間違いで削除（計算に使わない。行は残す） */
app.post("/settings/subscriptions/:id/:op", async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  const id = Number(c.req.param("id"));
  const op = c.req.param("op");
  if (!Number.isInteger(id) || (op !== "end" && op !== "delete")) return c.notFound();
  const now = nowIso();
  if (op === "end") {
    await run(c.env.DB, "UPDATE user_subscriptions SET end_month = ? WHERE id = ? AND user_id = ? AND removed_at IS NULL AND end_month IS NULL", now.slice(0, 7), id, user.id);
  } else {
    await run(c.env.DB, "UPDATE user_subscriptions SET removed_at = ? WHERE id = ? AND user_id = ? AND removed_at IS NULL", now, id, user.id);
  }
  return c.redirect(`/settings?saved=subscription-${op === "end" ? "ended" : "deleted"}#sub-h`, 303);
});

app.post("/settings/hourly-rate", async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  const raw = String(form["amount"] ?? "").trim();
  const amount = raw === "" ? 0 : Number(raw);
  if (!Number.isFinite(amount) || amount < 0 || amount > 1_000_000) return c.text("bad request", 400);
  const currency = form["currency"] === "USD" ? "USD" : "JPY";
  const now = nowIso();
  await run(
    c.env.DB,
    "INSERT OR REPLACE INTO hourly_rates (user_id, rate_micro, currency, effective_from, entered_at) VALUES (?, ?, ?, ?, ?)",
    user.id,
    Math.round(amount * 1_000_000),
    currency,
    now,
    now,
  );
  return c.redirect("/settings?saved=rate");
});

/** PC の接続解除：そのPCのキーを無効にする（以後、そのPCからの送信は受け付けない） */
app.post("/settings/devices/:id/revoke", async (c) => {
  const user = await currentUser(c);
  if (user === null) return loginRedirect(c);
  const form = await c.req.parseBody();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  await run(
    c.env.DB,
    // 組にした読み取り用キー（MCP）も一緒に無効にする
    "UPDATE api_keys SET revoked_at = ? WHERE (id = ? OR paired_with = ?) AND user_id = ? AND revoked_at IS NULL",
    nowIso(),
    c.req.param("id"),
    c.req.param("id"),
    user.id,
  );
  return c.redirect("/settings");
});
