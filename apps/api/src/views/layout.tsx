import type { Child } from "hono/jsx";

/**
 * 最小限の画面。装飾は使わず、文字の大きさと余白で情報の強弱をつける（UIガイド）。
 * 色は背景・本文・補足・操作色の4つだけ。背景は、指定しない限り白（ダークモードでも切り替えない）。
 */
const css = `
:root{color-scheme:light;--bg:#fff;--text:#16181d;--muted:#5b616e;--line:#e3e5e8;--hover:#f2f3f5;--action:#0b57d0;--action-text:#fff;--danger:#b3261e;--s1:#2a78d6;--s2:#eb6834;--s3:#1baf7a;--s4:#eda100}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.75 "Hiragino Sans","Noto Sans JP",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
/*
 * ヘッダーは画面の上に固定する（スクロールしても切り替えとアカウントに届く）。
 * sticky だと、端までスクロールしたときの跳ね返り（オーバースクロール）や横スクロールで動くので、fixed にして本文を下げる
 */
html,body{overscroll-behavior:none}
header{padding:0 24px;height:64px;display:flex;align-items:center;gap:40px;border-bottom:1px solid var(--line);position:fixed;top:0;left:0;right:0;z-index:20;background:var(--bg)}
body{padding-top:64px}
html{scroll-padding-top:80px}
/* 画面の切り替え（メルカリのヘッダーのように、文字のリンクを並べ、選んでいるものに下線） */
header nav.gnav{display:flex;align-self:stretch;gap:8px;overflow-x:auto;scrollbar-width:none}
header nav.gnav a{display:flex;align-items:center;padding:0 12px;color:var(--muted);text-decoration:none;font-size:15px;white-space:nowrap;border-bottom:2px solid transparent;margin-bottom:-1px}
header nav.gnav a:hover{color:var(--text)}
header nav.gnav a[aria-current="page"]{color:var(--text);font-weight:700;border-bottom-color:var(--text)}
header .acct-area{margin-left:auto;display:flex;align-items:center;gap:12px}
header .login{font-size:14px;font-weight:600;color:var(--text);text-decoration:none;padding:10px 4px}
header .login:hover{text-decoration:underline}
/* 問い合わせ（自分のアイコンの左）。主な操作ではないので、枠だけの控えめなリンクにする */
header a.contact{display:inline-flex;align-items:center;gap:6px;min-height:40px;padding:0 14px;border:1px solid var(--line);border-radius:8px;color:var(--text);font-size:14px;font-weight:600;text-decoration:none;white-space:nowrap}
header a.contact:hover{border-color:var(--muted);background:var(--hover)}
header a.contact:focus-visible{outline:3px solid var(--action);outline-offset:2px}
header a.contact svg{width:18px;height:18px;flex:none;color:var(--muted)}
@media (max-width:480px){header a.contact{padding:0 10px;min-width:40px;justify-content:center}header a.contact span{display:none}}
details.acct{position:relative;margin:0}
details.acct summary{list-style:none;cursor:pointer;display:flex;align-items:center;min-height:44px;min-width:44px;justify-content:center;border-radius:50%}
details.acct summary::-webkit-details-marker{display:none}
details.acct summary:focus-visible{outline:3px solid var(--action);outline-offset:2px}
.avatar{width:32px;height:32px;border-radius:50%;display:block;background:var(--hover);object-fit:cover}
span.avatar{display:flex;align-items:center;justify-content:center;font-size:14px;font-weight:700;color:var(--text)}
details.acct .menu{position:absolute;right:0;top:calc(100% + 8px);min-width:220px;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:8px 0;z-index:10;box-shadow:0 4px 16px rgba(0,0,0,.08)}
details.acct .menu .who{padding:8px 16px 12px;font-size:13px;color:var(--muted);border-bottom:1px solid var(--line);margin:0 0 8px}
details.acct .menu .who b{display:block;color:var(--text);font-size:15px}
details.acct .menu a,details.acct .menu button{display:block;width:100%;text-align:left;padding:10px 16px;min-height:0;border-radius:0;background:none;color:var(--text);font:inherit;font-size:14px;font-weight:400;text-decoration:none}
details.acct .menu a:hover,details.acct .menu button:hover{background:var(--hover)}
details.acct .menu form{margin:0}
.brand{display:inline-flex;align-items:center;min-height:44px;text-decoration:none}
.brand img{display:block;height:26px;width:auto}
main.narrow{max-width:560px;margin:0 auto;padding:72px 24px 120px}
h1{font-size:40px;line-height:1.3;margin:0 0 24px;font-weight:700;letter-spacing:-.01em}
p{margin:0 0 16px}
h2{font-size:22px;line-height:1.4;margin:96px 0 16px;font-weight:700}
.repos{list-style:none;padding:0;margin:0 0 24px;font-size:20px;line-height:2}
pre{margin:0;padding:16px 0;overflow-x:auto}code{font:15px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace}
a{color:var(--action)}
.lead{font-size:18px}
.muted{color:var(--muted);font-size:14px}
.code{font:600 32px/1.2 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.12em;margin:40px 0 8px}
dl{margin:40px 0;display:grid;grid-template-columns:max-content 1fr;gap:8px 24px}
dt{color:var(--muted);font-size:14px}dd{margin:0}
.actions{display:flex;gap:24px;align-items:center;margin-top:48px;flex-wrap:wrap}
button,.button{font:inherit;font-weight:600;border:0;border-radius:6px;padding:14px 28px;min-height:48px;cursor:pointer;background:var(--action);color:var(--action-text);text-decoration:none;display:inline-block}
button.text{background:none;color:var(--muted);padding:14px 0;font-weight:400;text-decoration:underline}
button:focus-visible,.button:focus-visible{outline:3px solid var(--action);outline-offset:3px}
.error{color:var(--danger)}
@media (max-width:860px){
  /* スマホ：1段目にロゴと自分のアイコン、2段目に画面の切り替え（横スクロール） */
  header{height:57px;flex-wrap:wrap;gap:0 16px;padding:0 16px}
  header .brand{height:56px}
  header nav.gnav{order:3;width:100%;height:48px;margin:0 -12px}
  body{padding-top:57px}
  /* 切り替えがある画面は2段（56 + 48 + 線1） */
  header:has(nav.gnav){height:105px}
  body:has(header nav.gnav){padding-top:105px}
  html{scroll-padding-top:120px}
  header nav.gnav a{padding:0 12px}
}
@media (max-width:480px){main.narrow{padding:40px 16px 96px}h1{font-size:30px}h2{margin-top:64px}.repos{font-size:17px}.code{font-size:26px}button,.button{width:100%;text-align:center}}
`;

/** 検索エンジン・SNS 向けの情報（Layout の seo） */
export interface PageSeo {
  description: string;
  /** 正規の URL（https://deploycast.jp/ など。絶対 URL） */
  url: string;
  /** 共有したときの画像（絶対 URL、1200×630） */
  image: string;
}

/** ヘッダー右上のアカウント。null はログインしていない（ログインへのリンクを出す） */
export interface HeaderAccount {
  login: string;
  /** GitHub のアイコン。なければ頭文字を出す */
  avatarUrl: string | null;
  settingsPath: string;
  logoutAction: string;
  /** トップ（説明）から開いたときに出す「ダッシュボード」 */
  dashboardPath?: string;
}

function Account({ account }: { account: HeaderAccount | null }) {
  if (account === null) {
    return (
      <a class="login" href="/login">
        ログイン
      </a>
    );
  }
  return (
    <details class="acct">
      <summary aria-label={`${account.login} のメニュー`}>
        {account.avatarUrl === null ? (
          <span class="avatar" aria-hidden="true">
            {account.login.charAt(0).toUpperCase()}
          </span>
        ) : (
          <img class="avatar" src={account.avatarUrl} alt="" width="32" height="32" />
        )}
      </summary>
      <div class="menu">
        <p class="who">
          ログイン中<b>{account.login}</b>
        </p>
        {account.dashboardPath !== undefined && <a href={account.dashboardPath}>ダッシュボード</a>}
        <a href={account.settingsPath}>設定</a>
        <form method="post" action={account.logoutAction}>
          <button type="submit">ログアウト</button>
        </form>
      </div>
    </details>
  );
}

/** ヘッダーの「お問い合わせ」。ログインしている人だけに出す（要件定義書 §4.6） */
function ContactLink() {
  return (
    <a class="contact" href="/contact" aria-label="お問い合わせ">
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M4 6h16v12H4z" />
        <path d="M4 7l8 6 8-6" />
      </svg>
      <span>お問い合わせ</span>
    </a>
  );
}

/** GitHub のアイコンの URL（ログイン名から） */
export function githubAvatarUrl(login: string): string {
  return `https://avatars.githubusercontent.com/${encodeURIComponent(login)}?s=64`;
}

/**
 * wide：ダッシュボードのように横幅を広く使う画面。css：画面ごとの追加スタイル
 * nav：ヘッダーに並べる画面の切り替え。account：右上のアカウント（undefined なら何も出さない）
 */
export function Layout(props: {
  title: string;
  children: Child;
  wide?: boolean;
  css?: string;
  nav?: Child;
  account?: HeaderAccount | null;
  /** 右上に、アカウントの手前に置くボタン（説明のページの「ログイン」「ダッシュボードを開く」など） */
  actions?: Child;
  /**
   * 検索エンジンに載せるページだけに渡す（今はトップだけ）。渡さないページは従来どおり noindex。
   * url は正規の URL（canonical・og:url）、image は SNS で共有したときの画像（1200×630）
   */
  seo?: PageSeo;
}) {
  const seo = props.seo;
  const fullTitle = `${props.title} | DeployCast`;
  return (
    <html lang="ja">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        {seo === undefined ? (
          <meta name="robots" content="noindex" />
        ) : (
          <>
            <meta name="description" content={seo.description} />
            <link rel="canonical" href={seo.url} />
            <meta property="og:type" content="website" />
            <meta property="og:site_name" content="DeployCast" />
            <meta property="og:locale" content="ja_JP" />
            <meta property="og:title" content={fullTitle} />
            <meta property="og:description" content={seo.description} />
            <meta property="og:url" content={seo.url} />
            <meta property="og:image" content={seo.image} />
            <meta property="og:image:width" content="1200" />
            <meta property="og:image:height" content="630" />
            <meta name="twitter:card" content="summary_large_image" />
            <meta name="twitter:title" content={fullTitle} />
            <meta name="twitter:description" content={seo.description} />
            <meta name="twitter:image" content={seo.image} />
          </>
        )}
        <title>{fullTitle}</title>
        {/* タブのアイコン。ダークモードのタブでは紺の部分を明るくした版を使う */}
        <link rel="icon" type="image/png" sizes="32x32" href="/brand/favicon-32.png" />
        <link rel="icon" type="image/png" sizes="32x32" href="/brand/favicon-32-dark.png" media="(prefers-color-scheme: dark)" />
        <link rel="icon" type="image/png" sizes="192x192" href="/brand/icon-192.png" />
        <link rel="apple-touch-icon" href="/brand/apple-touch-icon.png" />
        <style dangerouslySetInnerHTML={{ __html: css + (props.css ?? "") }} />
      </head>
      <body>
        <header>
          <a class="brand" href="/">
            <picture>
              <img src="/brand/logo.png" alt="DeployCast" width="148" height="26" />
            </picture>
          </a>
          {props.nav}
          {(props.account !== undefined || props.actions !== undefined) && (
            <div class="acct-area">
              {props.actions}
              {props.account != null && <ContactLink />}
              {props.account !== undefined && <Account account={props.account} />}
            </div>
          )}
        </header>
        <main class={props.wide === true ? "wide" : "narrow"}>{props.children}</main>
      </body>
    </html>
  );
}
