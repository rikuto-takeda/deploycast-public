/**
 * ダッシュボード。フェーズ2：まずは仮のデータ（モック）で画面を固める。
 * モックはローカル（PUBLIC_URL が localhost）のときだけ見られる。
 * 表示通貨の設定は、モックでは Cookie に保存する（本番ではユーザーの設定として DB に保存する）。
 */
import { type Context, Hono } from "hono";
import type { Child } from "hono/jsx";
import { getCookie, setCookie } from "hono/cookie";
import { mockDashboard } from "../mock/dashboard-fixture.ts";
import type { DashboardData } from "../domain/dashboard-types.ts";
import { accountCss, ChooseReposPage, chooseCss, ConnectPcPage, connectCss, ReposPage, SettingsPage } from "../views/account-pages.tsx";
import { Layout } from "../views/layout.tsx";
import { ApproveResult } from "./cli.tsx";
import { currentFx } from "../domain/fx.ts";
import { moneyFormat } from "../views/format.ts";
import { ProgressPage, progressCss } from "../views/progress-page.tsx";
import { ModelsPage, OverviewPage, pageCss, TasksPage } from "../views/project-pages.tsx";
import { type Section, Shell } from "../views/shell.tsx";

export const dashboard = new Hono<{ Bindings: Env }>();

type Ctx = Context<{ Bindings: Env }>;

const MOCK = "/__mock";
const PROJECT = `${MOCK}/p`;
const NOTICE = "これは仮のデータで表示しているモックです。";

/** モックのリポジトリ。長い名前の表示も確かめられるようにする */
const MOCK_REPOS = [
  { id: "web", fullName: "", variant: "normal" as const, progress: null, remainingMicro: null },
  { id: "mobile", fullName: "acme/mobile-app", variant: "normal" as const, progress: 0.25, remainingMicro: 41_000_000 },
  {
    id: "support",
    fullName: "acme-corporation/customer-support-dashboard-frontend",
    variant: "early" as const,
    progress: 0.1,
    remainingMicro: null,
  },
  { id: "infra", fullName: "acme/infra", variant: "early" as const, progress: null, remainingMicro: null },
] as const;
type MockRepo = (typeof MOCK_REPOS)[number];

/** サイドバーから外したモックのリポジトリ（Cookie にカンマ区切り）。本番ではユーザーの設定として DB に保存する */
const HIDDEN_COOKIE = "dc_mock_hidden";

function hiddenIds(c: Ctx): Set<string> {
  return new Set((getCookie(c, HIDDEN_COOKIE) ?? "").split(",").filter((id) => id.length > 0));
}

function mockData(repo: MockRepo, variant?: "normal" | "early") {
  const d = mockDashboard(variant ?? repo.variant);
  return repo.fullName === "" ? d : { ...d, project: { ...d.project, fullName: repo.fullName } };
}

const repoName = (repo: MockRepo) => mockData(repo).project.fullName;
const repoPath = (repo: MockRepo) => `${PROJECT}/${repo.id}`;
const sidebarRepo = (repo: MockRepo) => ({ fullName: repoName(repo), basePath: repoPath(repo), toggleAction: `${MOCK}/repos/${repo.id}/sidebar` });

/** モックの通貨の設定（Cookie に "JPY" / "USD"）。レートは本番と同じく自動取得したものを使う */
async function mockFormat(c: Ctx) {
  const fx = await currentFx(c.env);
  return moneyFormat({
    code: getCookie(c, "dc_mock_currency") === "JPY" ? "JPY" : "USD",
    jpyPerUsd: fx.jpyPerUsd,
    rateDate: fx.source === "fallback" ? null : fx.rateDate,
  });
}

function mockOnly(c: Ctx): boolean {
  return c.env.PUBLIC_URL.startsWith("http://localhost");
}

/** リポジトリ一覧・設定を開いているときは、最後に見ていたリポジトリ（Cookie）の項目をサイドバーに開いておく */
async function render(c: Ctx, section: Section, title: string, current: MockRepo | null, body: (f: ReturnType<typeof moneyFormat>) => Child) {
  if (!mockOnly(c)) return c.notFound();
  const f = await mockFormat(c);
  const hidden = hiddenIds(c);
  const open = current ?? MOCK_REPOS.find((r) => r.id === getCookie(c, "dc_mock_last")) ?? null;
  if (current !== null) setCookie(c, "dc_mock_last", current.id, { path: "/", httpOnly: true, sameSite: "Lax" });
  return c.html(
    <Shell
      title={title}
      section={section}
      repos={MOCK_REPOS.filter((r) => !hidden.has(r.id)).map(sidebarRepo)}
      hiddenRepos={MOCK_REPOS.filter((r) => hidden.has(r.id)).map(sidebarRepo)}
      current={open === null ? null : sidebarRepo(open)}
      tabs={current !== null}
      account={{ login: "your-github-name", avatarUrl: null, settingsPath: `${MOCK}/settings`, logoutAction: `${MOCK}/logout` }}
      backPath={new URL(c.req.url).pathname}
      csrf=""
      chooseReposPath={`${MOCK}/repos`}
      reposPath={`${MOCK}/repos`}
      settingsPath={`${MOCK}/settings`}
      notice={NOTICE}
    >
      <style dangerouslySetInnerHTML={{ __html: pageCss + progressCss + accountCss + connectCss }} />
      {body(f)}
    </Shell>,
  );
}

/**
 * 見本：あと何日の出し方（ADR 0023）。?days=size（機能の大きさから）／ assumed（記録が少ない）／ late（納期に遅れる）／
 * impossible（毎日でも間に合わない）／ milestone（Milestone の期日）
 */
function withDaysVariant(d: DashboardData, v: string | undefined): DashboardData {
  if (d.daysLeft.kind !== "ok" || d.deadline === null) return d;
  const days = d.daysLeft.value;
  const dl = d.deadline;
  switch (v) {
    case "size":
      return { ...d, daysLeft: { kind: "ok", value: { ...days, basis: "size" } } };
    case "assumed":
      return { ...d, daysLeft: { kind: "ok", value: { ...days, basis: "bottomup", assumedDaily: true, calendarDays: 9, workDays: 9, finishOn: "2026-10-16" } } };
    case "late":
      return { ...d, deadline: { ...dl, dueOn: "2026-10-16", outlook: "behind", slackDays: null, lateDays: 5, neededDaysPerWeek: 7 } };
    case "impossible":
      return { ...d, deadline: { ...dl, dueOn: "2026-10-10", outlook: "behind", slackDays: null, lateDays: 11, neededDaysPerWeek: null } };
    case "milestone":
      return { ...d, deadline: { ...dl, source: "milestone" } };
    default:
      return d;
  }
}

function mockRepo(c: Ctx): MockRepo | null {
  return MOCK_REPOS.find((r) => r.id === c.req.param("id")) ?? null;
}

// 以前のモックの URL（/__mock/p、/__mock/p/tasks など）は、最初のリポジトリへ
dashboard.get(PROJECT, (c) => c.redirect(repoPath(MOCK_REPOS[0])));
dashboard.get(`${MOCK}/dashboard`, (c) => c.redirect(repoPath(MOCK_REPOS[0])));

dashboard.get(`${PROJECT}/:id`, async (c) => {
  const repo = mockRepo(c);
  if (repo === null) return c.redirect(repoPath(MOCK_REPOS[0]));
  const variant = c.req.query("variant");
  const d = withDaysVariant(mockData(repo, variant === "early" || variant === "normal" ? variant : undefined), c.req.query("days"));
  // 見本：共有のリポジトリで、記録していない人がいるとき（ADR 0021）
  const team = {
    authors: 5,
    missingCount: 2,
    missing: ["sato-dev", "tanaka-k"],
    invite: "acme/web-app の AI 開発のコストを、DeployCast で記録しています。https://deploycast.jp に GitHub でログインし、画面の案内どおりに PC をつないでください（コマンドを1回実行するだけで、数分で終わります）。",
  };
  // 見本：サブスクで節約できた金額（ADR 0022）。?savings=minus で高くついているとき
  const minus = c.req.query("savings") === "minus";
  const savings = {
    s: {
      kind: "ok" as const,
      savedMicro: minus ? -42_300_000 : 312_450_000,
      apiMicro: minus ? 57_700_000 : 512_450_000,
      feeMicro: minus ? 100_000_000 : 200_000_000,
      months: 2,
      since: "2026-09",
      plans: [{ tool: "claude-code" as const, plan: "claude_max_5x" as const }],
      unpriced: [],
    },
    settingsPath: `${MOCK}/settings#sub-h`,
  };
  return render(c, "overview", "概要", repo, (f) => (
    <OverviewPage d={d} f={f} tasksPath={`${repoPath(repo)}/tasks`} team={team} savings={savings} deadlineForm={{ action: "#", csrf: "mock" }} />
  ));
});
dashboard.get(`${PROJECT}/:id/tasks`, async (c) => {
  const repo = mockRepo(c);
  if (repo === null) return c.notFound();
  return render(c, "tasks", "タスク", repo, (f) => <TasksPage d={mockData(repo)} f={f} csrf="" stateAction={() => "#"} bulkAction="#" />);
});
dashboard.get(`${PROJECT}/:id/progress`, async (c) => {
  const repo = mockRepo(c);
  if (repo === null) return c.notFound();
  // 見本：?rate=1 で時給（3,000円）を入れたとき
  const hourly = c.req.query("rate") === "1" ? { usdMicroPerHour: 20_000_000 } : null;
  return render(c, "progress", "コストと進み具合", repo, (f) => <ProgressPage d={mockData(repo)} f={f} hourly={hourly} settingsPath={`${MOCK}/settings`} />);
});
dashboard.get(`${PROJECT}/:id/models`, async (c) => {
  const repo = mockRepo(c);
  if (repo === null) return c.notFound();
  return render(c, "models", "モデル", repo, (f) => <ModelsPage rows={mockData(repo).models} f={f} />);
});

dashboard.get(`${MOCK}/repos`, (c) => {
  const hidden = hiddenIds(c);
  return render(c, "repos", "リポジトリ", null, (f) => (
    <ReposPage
      f={f}
      csrf=""
      addUrl={`${MOCK}/repos`}
      repos={MOCK_REPOS.map((r) => {
        const d = mockData(r);
        const own = r.fullName === "";
        return {
          fullName: repoName(r),
          href: repoPath(r),
          inSidebar: !hidden.has(r.id),
          sidebarAction: `${MOCK}/repos/${r.id}/sidebar`,
          progress: own ? d.progress.done / (d.progress.done + d.progress.open) : r.progress,
          remainingMicro: own ? (d.remaining.kind === "ok" ? d.remaining.value.micro : null) : r.remainingMicro,
        };
      })}
    />
  ));
});

/** サイドバーへの表示・非表示。記録は消さない */
dashboard.post(`${MOCK}/repos/:id/sidebar`, async (c) => {
  if (!mockOnly(c)) return c.notFound();
  const repo = mockRepo(c);
  if (repo === null) return c.notFound();
  const form = await c.req.parseBody();
  const hidden = hiddenIds(c);
  if (form["show"] === "1") hidden.delete(repo.id);
  else hidden.add(repo.id);
  setCookie(c, HIDDEN_COOKIE, [...hidden].join(","), { path: "/", httpOnly: true, sameSite: "Lax", maxAge: 365 * 86400 });
  const back = form["back"];
  return c.redirect(typeof back === "string" && back.startsWith(`${MOCK}/`) ? back : `${MOCK}/repos`);
});

dashboard.get(`${MOCK}/settings`, (c) =>
  render(
    c,
    "settings",
    "設定",
    null,
    (f) => (
      <SettingsPage
        f={f}
        action={`${MOCK}/settings`}
        devicesAction={`${MOCK}/settings/devices`}
        csrf=""
        saved={c.req.query("saved") === "1"}
        hourlyRate={null}
        hourlyAction={`${MOCK}/settings`}
        githubLogin="your-github-name"
        subscription={{
          detected: [
            { tool: "claude-code", plan: "claude_max_5x" },
            { tool: "codex", plan: null },
          ],
          items: [
            { id: 1, service: "claude", plan: "claude_max_5x", custom: null, startMonth: "2026-08", endMonth: null },
            { id: 2, service: "chatgpt", plan: "chatgpt_plus", custom: null, startMonth: null, endMonth: null },
            { id: 3, service: "claude", plan: "custom", custom: { amount: 4500, currency: "JPY" }, startMonth: "2026-06", endMonth: "2026-09" },
          ],
          addAction: `${MOCK}/settings`,
          itemAction: () => `${MOCK}/settings`,
        }}
        devices={[
          { id: "1", name: "takeriku-mac", lastUsedAt: new Date().toISOString() },
          { id: "2", name: "office-desktop", lastUsedAt: null },
        ]}
      />
    ),
  ),
);

dashboard.post(`${MOCK}/settings`, async (c) => {
  if (!mockOnly(c)) return c.notFound();
  const form = await c.req.parseBody();
  setCookie(c, "dc_mock_currency", form["currency"] === "JPY" ? "JPY" : "USD", { path: "/", httpOnly: true, sameSite: "Lax", maxAge: 365 * 86400 });
  return c.redirect(`${MOCK}/settings?saved=1`);
});


// モックのログアウト：本当のログイン状態は変えず、モックの最初の画面に戻るだけ
dashboard.post(`${MOCK}/logout`, (c) => (mockOnly(c) ? c.redirect(repoPath(MOCK_REPOS[0])) : c.notFound()));

/**
 * 記録するリポジトリを選ぶページの見本（GitHub につながずに見るため）。
 * state=new：App をまだ入れていない人／all：「すべてのリポジトリ」を許可／limited：GitHub 側で絞っている
 */
dashboard.get(`${MOCK}/repos/choose`, (c) => {
  if (!mockOnly(c)) return c.notFound();
  const state = c.req.query("state");
  const repos = [
    { githubRepoId: 1, fullName: "your-github-name/shop-app", chosen: false },
    { githubRepoId: 2, fullName: "your-github-name/blog", chosen: false },
    { githubRepoId: 3, fullName: "your-github-name/dotfiles", chosen: false },
    { githubRepoId: 4, fullName: "your-team/admin-console", chosen: false },
    { githubRepoId: 5, fullName: "friend-name/hackathon", chosen: false },
  ];
  return c.html(
    <Layout title="記録するリポジトリ" css={chooseCss + connectCss} account={{ login: "your-github-name", avatarUrl: null, settingsPath: `${MOCK}/settings`, logoutAction: `${MOCK}/logout` }}>
      <ChooseReposPage
        repos={state === "new" ? null : repos}
        limited={state === "limited"}
        autoAdd={state !== "limited"}
        selfLogin="your-github-name"
        orgInstallUrl="https://github.com/apps/atoikura-dev/installations/select_target"
        ownerRequest="AI 開発のコストを記録する DeployCast（https://deploycast.jp）を使いたいので、このリポジトリに DeployCast の GitHub App を入れてもらえますか？ 次のページの「Install」から入れられます（読むのは Issue・PR の動きと数値だけで、ソースコードは読みません）。 https://github.com/apps/atoikura-dev/installations/new"
        action={`${MOCK}/repos/choose`}
        installUrl="https://github.com/apps/atoikura-dev/installations/new"
        csrf=""
      />
    </Layout>,
  );
});

dashboard.post(`${MOCK}/repos/choose`, (c) => (mockOnly(c) ? c.redirect(`${MOCK}/connect`) : c.notFound()));

/** PC のつなぎ方の見本。devices=1 で、もうつないでいるときの表示 */
dashboard.get(`${MOCK}/connect`, (c) => {
  if (!mockOnly(c)) return c.notFound();
  return c.html(
    <Layout title="PC をつなぐ" css={connectCss} account={{ login: "your-github-name", avatarUrl: null, settingsPath: `${MOCK}/settings`, logoutAction: `${MOCK}/logout` }}>
      <ConnectPcPage devices={Number(c.req.query("devices") ?? 0) || 0} nextPath={repoPath(MOCK_REPOS[0])} />
    </Layout>,
  );
});

/** CLI の接続を決めたあとの画面の見本。deny=1 で「接続しない」を選んだとき */
dashboard.get(`${MOCK}/cli/approved`, (c) => (mockOnly(c) ? c.html(<ApproveResult approve={c.req.query("deny") !== "1"} />) : c.notFound()));
