/**
 * ログイン後の画面の共通の枠。
 *
 * - 左のサイドバー：リポジトリの切り替えと設定だけ。サイドバーに出すリポジトリの追加・外すもサイドバーの中で行う（記録は消さない）
 * - ヘッダー：開いているリポジトリの中の画面（概要・タスク・コストと進み具合・モデル）を切り替える（メルカリのヘッダーのように）。右上は自分のアイコン
 * - リポジトリ名は、オーナー名を省いてリポジトリ名だけを出す（同じ名前が並ぶときだけオーナー名を添える）
 * - 表示名は普段の言葉にする（タスクはボードで見せる。WBS・EVM は作らない。要件定義書 §9、ADR 0009）
 * - アイコンだけの操作にはしない（GOOD_REFERENCES：Midjourney の Do Not Copy）
 * - スマホではサイドバーを、画面上部の折りたたみ（リポジトリを切り替え）にする。ヘッダーの切り替えは横スクロール
 * - JavaScript なしで動く（追加の一覧は details、追加・外すはフォーム送信）
 */
import type { Child } from "hono/jsx";
import { type HeaderAccount, Layout } from "./layout.tsx";

export type Section = "overview" | "tasks" | "progress" | "models" | "repos" | "settings" | "admin";

export interface SidebarRepo {
  fullName: string;
  basePath: string;
  /** サイドバーへの表示・非表示の切り替えの送り先（POST。show=1 で表示） */
  toggleAction: string;
}

export interface ShellProps {
  title: string;
  section: Section;
  /** サイドバーに出しているリポジトリ */
  repos: SidebarRepo[];
  /** サイドバーから外しているリポジトリ（「リポジトリを追加」の中に出す） */
  hiddenRepos: SidebarRepo[];
  /** 表示中のリポジトリ。外していても、見ている間はサイドバーに出す（リポジトリ一覧・設定では null のこともある） */
  current: SidebarRepo | null;
  /** ヘッダーに画面の切り替えを出すか（リポジトリの中の画面のとき） */
  tabs: boolean;
  /** ヘッダー右上の自分のアカウント */
  account: HeaderAccount;
  /** 追加・外すのあとに戻るパス */
  backPath: string;
  csrf: string;
  /** 記録するリポジトリを選ぶページ */
  chooseReposPath: string;
  reposPath: string;
  settingsPath: string;
  /** 運営者のときだけ：ヘッダーの「モデル」の隣に出す、運営者の画面（AIの利用料）へのリンク */
  adminPath?: string | undefined;
  notice?: string;
  children: Child;
}

const css = `
.app{padding-left:248px;min-height:calc(100vh - 64px)}
/* サイドバーはヘッダーの下に固定し、リポジトリが多いときはサイドバーの中だけスクロールする */
aside.side{padding:24px 16px 48px 24px;position:fixed;top:64px;left:0;bottom:0;width:248px;overflow-y:auto;overscroll-behavior:contain;background:var(--bg);z-index:10}
.mswitch{display:none}
.side .label{font-size:13px;color:var(--muted);margin:0 0 6px;padding-left:12px}
.side ul{list-style:none;margin:0;padding:0}
.side li+li{margin-top:2px}
.side .row{display:flex;align-items:center;border-radius:6px}
.side .row:hover,.side .row:focus-within{background:var(--hover)}
.side li.cur .row{background:var(--hover)}
/* 長いリポジトリ名は GitHub と同じく1行で省略し、全体は title で見せる。先にオーナー名を縮め、リポジトリ名を残す */
.side a.rname{flex:1;min-width:0;display:flex;white-space:nowrap;padding:8px 4px 8px 12px;color:var(--muted);text-decoration:none;font-size:14px}
.side a.rname span{min-width:0;overflow:hidden;text-overflow:ellipsis}
.side a.rname .n{flex-shrink:1}
.side a.rname .o{flex-shrink:100;min-width:2.5em;font-size:12px;padding-left:6px;align-self:center}
.side a.rname .n{color:var(--text)}
.side li.cur a.rname{font-weight:700}
.side form{margin:0}
/* 「外す」はマウスを乗せたとき・キーボードで選んだときに出す。タッチの端末では常に出す */
.side button.mini{background:none;color:var(--muted);font:inherit;font-size:12px;font-weight:400;padding:0 10px;min-height:36px;border-radius:6px;opacity:0;white-space:nowrap}
.side .row:hover button.mini,.side .row:focus-within button.mini{opacity:1}
@media (hover:none){.side button.mini{opacity:1}}
.side button.mini:hover{color:var(--text);text-decoration:underline}
.side details.add{margin-top:8px}
.side details.add summary{list-style:none;cursor:pointer;padding:8px 12px;border-radius:6px;color:var(--muted);font-size:14px}
.side details.add summary::-webkit-details-marker{display:none}
.side details.add summary:hover{color:var(--text);background:var(--hover)}
.side details.add[open] summary{color:var(--text)}
.side .add-body{padding:4px 0 8px 12px}
.side .add-body button.pick{display:block;width:100%;text-align:left;background:none;color:var(--text);font:inherit;font-size:14px;font-weight:400;padding:7px 12px;min-height:0;border-radius:6px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.side .add-body button.pick:hover{background:var(--hover)}
.side .add-body .none{color:var(--muted);font-size:13px;margin:4px 12px 8px}
.side .add-body a{display:block;font-size:13px;padding:6px 12px}
.side .lower{margin-top:28px;padding-top:20px;border-top:1px solid var(--line)}
.side .lower a{display:block;padding:9px 12px;border-radius:6px;color:var(--muted);text-decoration:none;font-size:15px}
.side .lower a:hover{color:var(--text);background:var(--hover)}
.side .lower a[aria-current="page"]{color:var(--text);font-weight:700;background:var(--hover)}
.content{min-width:0}
.content .notice{max-width:1040px;margin:24px auto 0;padding:0 24px;color:var(--muted);font-size:14px}
@media (max-width:860px){
  .app{padding-left:0}
  /* スマホでは、サイドバーの代わりに上部の折りたたみ（リポジトリを切り替え）を出す */
  aside.side{display:none}
  .mswitch{display:block;padding:0 16px;border-bottom:1px solid var(--line)}
  .mswitch > summary{list-style:none;cursor:pointer;padding:12px 0;font-size:14px;color:var(--muted);display:flex;gap:12px;justify-content:space-between}
  .mswitch > summary::-webkit-details-marker{display:none}
  .mswitch > summary b{color:var(--text);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .mswitch > summary::after{content:"切り替え";text-decoration:underline;flex-shrink:0}
  .mswitch[open] > summary::after{content:"閉じる"}
  .mswitch .side{position:static;height:auto;overflow:visible;padding:0 0 16px}
}
`;

const shortName = (fullName: string) => fullName.slice(fullName.indexOf("/") + 1);

/** リポジトリ名だけを出す。同じ名前のリポジトリが他にあるときだけ、オーナー名を薄く添える */
function RepoName({ fullName, all }: { fullName: string; all: readonly SidebarRepo[] }) {
  const name = shortName(fullName);
  const duplicated = all.some((r) => r.fullName !== fullName && shortName(r.fullName) === name);
  if (!duplicated) return <span class="n">{name}</span>;
  return (
    <>
      <span class="n">{name}</span>
      <span class="o">{` ${fullName.slice(0, fullName.indexOf("/"))}`}</span>
    </>
  );
}

function Toggle(props: { repo: SidebarRepo; show: boolean; csrf: string; back: string; children: Child; class: string; label: string }) {
  return (
    <form method="post" action={props.repo.toggleAction}>
      <input type="hidden" name="csrf" value={props.csrf} />
      <input type="hidden" name="show" value={props.show ? "1" : "0"} />
      <input type="hidden" name="back" value={props.back} />
      <button type="submit" class={props.class} aria-label={props.label} title={props.label}>
        {props.children}
      </button>
    </form>
  );
}

function Tab(props: { href: string; current: boolean; children: Child }) {
  return (
    <a href={props.href} aria-current={props.current ? "page" : undefined}>
      {props.children}
    </a>
  );
}

/** サイドバーの中身。デスクトップのサイドバーとスマホの折りたたみで同じものを使う */
function SideContents(props: ShellProps & { idPrefix: string }) {
  const cur = props.current;
  const isShown = (r: SidebarRepo) => props.repos.some((x) => x.basePath === r.basePath);
  // 外しているリポジトリを開いているときは、先頭に出す（見ている間だけ）
  const list = cur === null || isShown(cur) ? props.repos : [cur, ...props.repos];
  const hidden = props.hiddenRepos.filter((r) => cur === null || r.basePath !== cur.basePath);
  const labelId = `${props.idPrefix}-repos`;
  return (
    <>
      <p class="label" id={labelId}>
        リポジトリ
      </p>
      <ul aria-labelledby={labelId}>
        {list.map((r) => {
          const isCur = cur !== null && r.basePath === cur.basePath;
          const shown = isShown(r);
          return (
            <li class={isCur ? "cur" : undefined}>
              <div class="row">
                <a class="rname" href={r.basePath} title={shortName(r.fullName)} aria-current={isCur ? "page" : undefined}>
                  <RepoName fullName={r.fullName} all={[...props.repos, ...props.hiddenRepos]} />
                </a>
                <Toggle
                  repo={r}
                  show={!shown}
                  csrf={props.csrf}
                  back={props.backPath}
                  class="mini"
                  label={shown ? `${shortName(r.fullName)} をサイドバーから外す` : `${shortName(r.fullName)} をサイドバーに追加`}
                >
                  {shown ? "外す" : "追加"}
                </Toggle>
              </div>
            </li>
          );
        })}
      </ul>
      <details class="add">
        <summary>＋ リポジトリを追加</summary>
        <div class="add-body">
          {hidden.length === 0 ? (
            <p class="none">外しているリポジトリはありません。</p>
          ) : (
            hidden.map((r) => (
              <Toggle repo={r} show csrf={props.csrf} back={props.backPath} class="pick" label={`${shortName(r.fullName)} をサイドバーに追加`}>
                <RepoName fullName={r.fullName} all={[...props.repos, ...props.hiddenRepos]} />
              </Toggle>
            ))
          )}
          <a href={props.chooseReposPath}>記録するリポジトリを選ぶ</a>
          <a href={props.reposPath}>すべてのリポジトリを見る</a>
        </div>
      </details>
      <nav class="lower" aria-label="全体">
        <a href={props.settingsPath} aria-current={props.section === "settings" ? "page" : undefined}>
          設定
        </a>
      </nav>
    </>
  );
}

export function Shell(props: ShellProps) {
  const cur = props.current;
  const s = props.section;
  const nav =
    props.tabs && cur !== null ? (
      <nav class="gnav" aria-label={`${shortName(cur.fullName)} の画面`}>
        <Tab href={cur.basePath} current={s === "overview"}>
          概要
        </Tab>
        <Tab href={`${cur.basePath}/tasks`} current={s === "tasks"}>
          タスク
        </Tab>
        <Tab href={`${cur.basePath}/progress`} current={s === "progress"}>
          コストと進み具合
        </Tab>
        <Tab href={`${cur.basePath}/models`} current={s === "models"}>
          モデル
        </Tab>
        {props.adminPath !== undefined && (
          <Tab href={props.adminPath} current={s === "admin"}>
            管理者
          </Tab>
        )}
      </nav>
    ) : undefined;
  return (
    <Layout title={props.title} css={css} wide nav={nav} account={props.account}>
      <div class="app">
        <aside class="side" aria-label="リポジトリの切り替え">
          <SideContents {...props} idPrefix="side" />
        </aside>
        <div class="content">
          <details class="mswitch">
            <summary>
              <b>{cur === null ? "リポジトリを切り替え" : shortName(cur.fullName)}</b>
            </summary>
            <div class="side">
              <SideContents {...props} idPrefix="mside" />
            </div>
          </details>
          {props.notice !== undefined && <p class="notice">{props.notice}</p>}
          {props.children}
        </div>
      </div>
    </Layout>
  );
}
