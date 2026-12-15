/**
 * トップ（/）：DeployCast の説明。ログインしていてもいなくても見られる。
 *
 * ファーストビューはユーザーのデザイン（2026-10-07）に合わせた画面見本を配置する。
 * その次に、よくある悩みと解決（landing-worries.tsx）。
 * それより下は1セクション1メッセージで、セクションごとに構成を変える（定義の一覧 → 一文の主張 → 手順 → 2列の対比 → 質問 → 締め）。
 * 画面の見本は画像ではなく、実際の画面と同じ文字組みで描く（コンテンツそのものをデザインにする）。
 * 長期の目標（要件定義書 §1.2.1、社外秘）はここに書かない。
 */
import { HowTo, howCss } from "./landing-how.tsx";
import { Privacy, privacyCss } from "./landing-privacy.tsx";
import { ThreeNumbers, threeCss } from "./landing-three.tsx";
import { Worries, worriesCss } from "./landing-worries.tsx";
import { Learn, learnCss } from "./landing-learn.tsx";
import { GithubMark, LandingHero, heroCss } from "./landing-hero.tsx";
import { Illustration } from "./illustration.tsx";
import { Layout, type HeaderAccount } from "./layout.tsx";

const css = `
.lp{--gutter:24px}
.lp figure{margin:0}
.lp section{max-width:1120px;margin:0 auto;padding:0 var(--gutter)}
.lp .eyebrow{font-size:14px;color:var(--muted);margin:0 0 20px}
.lp h2{font-size:40px;line-height:1.35;margin:0 0 24px;letter-spacing:-.01em}
.lp .body{font-size:17px;color:var(--muted);max-width:34em}

/* 3. 見積もりの自動化：文書から見込みまでを絵で見せる */
.claim{max-width:1536px!important;display:grid;grid-template-columns:minmax(0,1.08fr) minmax(0,.92fr);grid-template-areas:"art head" "art sources";column-gap:clamp(44px,6vw,96px);row-gap:32px;align-items:center;padding:24px clamp(24px,5vw,76px) 160px!important;color:#0b1321}
.claim .head{grid-area:head;align-self:end}
.claim h2{font-size:clamp(46px,4.2vw,64px);line-height:1.16;letter-spacing:-.045em;margin:0 0 24px}
.claim h2 span{display:block}
.claim .intro{font-size:19px;line-height:1.8;color:#5b6980;margin:0;max-width:28em}
.claim .art{grid-area:art;min-width:0;align-self:center}
.claim .art img{display:block;width:100%;height:auto}
.claim .sources{grid-area:sources;align-self:start;border-top:1px solid #dce3eb}
.claim .source{display:grid;grid-template-columns:112px minmax(0,1fr);gap:24px;padding:22px 0;border-bottom:1px solid #dce3eb}
.claim .source strong{font-size:15px;line-height:1.7;color:#0b1321}
.claim .source p{font-size:16px;line-height:1.8;color:#5b6980;margin:0}

/* 4. はじめかた（landing-how.tsx） */

/* 6. 送るもの・送らないもの（landing-privacy.tsx） */

/* よくある質問 */
.pricing{padding-bottom:120px !important}
.faq{padding-bottom:160px !important}
.faq .qs{margin-top:40px;border-top:1px solid var(--line);max-width:860px}
.faq details{border-bottom:1px solid var(--line)}
.faq summary{list-style:none;cursor:pointer;padding:22px 40px 22px 0;font-size:18px;font-weight:700;position:relative}
.faq summary::-webkit-details-marker{display:none}
.faq summary::after{content:"＋";position:absolute;right:4px;top:22px;color:var(--muted);font-weight:400}
.faq details[open] summary::after{content:"−"}
.faq summary:focus-visible{outline:3px solid var(--action);outline-offset:2px}
.faq details p{margin:0 0 24px;color:var(--muted);max-width:44em}

/* ヘッダー（説明のページだけ）：真ん中に目次、右にログインとはじめるボタン */
header .lpnav{display:flex;gap:36px;margin:0 auto}
header .lpnav a{color:var(--text);text-decoration:none;font-size:15px;font-weight:600}
header .lpnav a:hover{text-decoration:underline}
header .acct-area{margin-left:0}
header .hbtn{min-height:44px;padding:10px 22px;white-space:nowrap;font-size:14px;border-radius:8px;display:inline-flex;align-items:center;text-decoration:none;font-weight:600}
header .hbtn.ghost{border:1px solid var(--line);color:var(--text)}
header .hbtn.ghost:hover{border-color:var(--muted)}
header:has(.lpnav){height:76px;padding:0 3%;background:#fff}
body:has(header .lpnav){padding-top:76px}
header .lpnav{gap:46px}
header .lpnav a{font-size:16px;color:#101725}
header .hbtn{min-height:50px;font-size:16px}
header .hbtn.ghost{background:#fff;padding-inline:23px}
header .hbtn.button{background:#0865f5;color:#fff;padding-inline:24px;gap:10px}
header .hbtn svg{width:20px;height:20px;flex:none}
header .brand img{height:30px}

/* 7. 締め */
.close{padding-bottom:144px !important}
.close h2{font-size:48px;margin-bottom:16px}
.close p{color:var(--muted);margin:0 0 40px}
.lp footer{max-width:1120px;margin:0 auto;padding:0 var(--gutter) 48px;color:var(--muted);font-size:13px}
.lp footer p{margin:0;padding-top:32px;border-top:1px solid var(--line)}

@media (max-width:1100px){
  header .lpnav{display:none}
  header .acct-area{margin-left:auto}
  .claim{grid-template-columns:minmax(0,1fr);grid-template-areas:"head" "art" "sources";row-gap:28px}
  .claim .art{width:min(100%,700px)}
}
@media (max-width:860px){
  header:has(.lpnav){height:64px;padding:0 16px}
  body:has(header .lpnav){padding-top:64px}
  header .acct-area{margin-left:auto}
  /* 共通のヘッダーはスマホで折り返す設定なので、ここでは1行に収める（ボタンが2行目に落ちないように） */
  header:has(.lpnav){flex-wrap:nowrap;gap:12px}
  header .brand{height:auto}
  header .brand img{height:24px}
  header .hbtn{min-height:40px;padding:6px 14px;font-size:14px;gap:8px}
  header .hbtn svg{width:16px;height:16px}
}
@media (max-width:360px){
  header .brand img{height:20px}
  header .hbtn{padding:6px 10px;font-size:13px}
  header .hbtn svg{display:none}
}
@media (max-width:720px){
  .lp{--gutter:16px}
  .lp h2{font-size:30px}
  .claim{padding:0 16px 96px!important;row-gap:20px}
  .claim h2{font-size:clamp(34px,9vw,42px);margin-bottom:16px}
  .claim .intro{font-size:16px}
  .claim .source{grid-template-columns:minmax(0,1fr);gap:4px;padding:16px 0}
  .claim .source p{font-size:15px}
  .faq{padding-bottom:96px !important}
  .faq summary{font-size:16px}
  .close h2{font-size:32px}
}
`;

export interface LandingProps {
  /** ログインしていれば、ヘッダー右上に自分のアイコンを出し、ボタンを「ダッシュボードを開く」にする */
  account: HeaderAccount | null;
  dashboardPath: string;
  loginPath: string;
}

function Cta({ props }: { props: LandingProps }) {
  return props.account === null ? (
    <a class="button" href={props.loginPath}>
      GitHub ではじめる<span class="arrow" aria-hidden="true">→</span>
    </a>
  ) : (
    <a class="button" href={props.dashboardPath}>
      ダッシュボードを開く<span class="arrow" aria-hidden="true">→</span>
    </a>
  );
}

const FAQ = [
  {
    q: "料金はかかりますか？",
    a: "現在、料金は無料です。クレジットカードの登録などはいりません。",
  },
  {
    q: "コードや会話の中身は送られますか？",
    a: "送りません。PC から送るのは、使ったトークンの数・モデルの名前・時刻・ブランチ名・変更した行数などの数字だけです。GitHub からは、README や要件定義などの文書・Issue・PR・コミットメッセージを読み取り、機能の一覧づくりと、どの機能の作業かの判定のために AI で分析します。ソースコードは読まず、これらの原文は保存しません。",
  },
  {
    q: "どの AI ツールに対応していますか？",
    a: "Claude Code・Codex・Antigravity に対応しています。npx deploycast init を実行すると、PC に入っているものに hooks を設定します。ほかのツールにも対応していく予定です。",
  },
  {
    q: "記録するのに、AI の利用料はかかりますか？",
    a: "かかりません。使ったトークンの数は、あなたの PC の中で DeployCast の CLI が数えるだけで、Claude や ChatGPT などの AI は使いません。Claude Code の会話にも何も足さないので、Claude Code のトークンも増えません。記録は Claude Code の応答が終わったあとに裏で行うので、作業を待たせることもありません。",
  },
  {
    q: "見積もりを入力する必要はありますか？",
    a: "ありません。リポジトリの要件定義書から作る機能の一覧を自動でつくり、コミットと AI の使用量から自動で計算します。要件定義書がないリポジトリでは、ここまでの金額だけを表示します。",
  },
  {
    q: "定額プランで使っていても、金額は出ますか？",
    a: "出ます。使った量を API の料金で換算した金額を表示します。実際の請求額とは異なります。",
  },
  {
    q: "GitHub にはどんな権限を渡しますか？",
    a: "選んだリポジトリの読み取りだけです（文書・Issue・PR・コミット・CI の結果）。書き込みはしません。対象のリポジトリは、あとからいつでも選び直せます。",
  },
] as const;

/**
 * トップは検索エンジンに載せる（2026-11-13 の SEO 点検。noindex を外すことは承認済み）。
 * URL は本番のドメインに固定する（api.deploycast.jp や workers.dev で開かれても、正規の URL は deploycast.jp）
 */
const SITE_URL = "https://deploycast.jp";
export const LANDING_SEO = {
  description:
    "GitHub と Claude Code・Codex・Antigravity をつなぐだけで、AI開発にここまで使った金額・あといくら・あと何日を自動で見積もるツール。見積もりの入力は不要、PC から送るのは数字だけ。現在は無料で使えます。",
  url: `${SITE_URL}/`,
  image: `${SITE_URL}/brand/og-image.jpg`,
} as const;

export function LandingPage(props: LandingProps) {
  const loggedIn = props.account !== null;
  // ヘッダーの右上は、ログイン前は「GitHubでログイン」、ログイン後は自分のアイコンだけ（ダッシュボードへはアイコンのメニューと、真ん中のボタンから）
  const actions = loggedIn ? undefined : (
    <a class="button hbtn" href={props.loginPath}>
      <GithubMark />
      GitHubでログイン
    </a>
  );
  const nav = (
    <nav class="lpnav" aria-label="このページの目次">
      <a href="#numbers">機能</a>
      <a href="#how">はじめかた</a>
      <a href="#pricing">料金</a>
      <a href="#faq">よくある質問</a>
    </nav>
  );
  return (
    <Layout
      title="AI開発、あといくら？残りコストと日数を自動見積もり"
      seo={LANDING_SEO}
      css={css + worriesCss + threeCss + learnCss + howCss + privacyCss + heroCss}
      wide
      nav={nav}
      {...(actions ? { actions } : {})}
      {...(loggedIn ? { account: props.account } : {})}
    >
      <div class="lp">
        <LandingHero loginPath={props.loginPath} dashboardPath={props.dashboardPath} loggedIn={loggedIn} />
        <Worries />
        <ThreeNumbers />

        <section class="claim" aria-labelledby="claim-h">
          <div class="head">
            <h2 id="claim-h"><span>見積もりは、</span><span>入力しなくていい。</span></h2>
            <p class="intro">要件定義書や README に作りたいものの説明があれば、見積もりのための表を別に作る必要はありません。</p>
          </div>
          <figure class="art" aria-hidden="true">
            <Illustration name="estimate-automatic" widths={[768, 1280]} sizes="(max-width: 720px) 100vw, 55vw" width={1536} height={1024} />
          </figure>
          <div class="sources">
            <div class="source"><strong>GitHubから</strong><p>作る機能の一覧を自動でつくり、コミットから進んだ機能を読み取ります。</p></div>
            <div class="source"><strong>手元のPCから</strong><p>Claude Code・Codex・Antigravity の使用量が自動で届きます。</p></div>
          </div>
        </section>

        <Learn />

        <HowTo />

        <Privacy />

        <section class="pricing" id="pricing" aria-labelledby="pricing-h">
          <h2 id="pricing-h">現在、料金は無料です。</h2>
          <p class="body">クレジットカードの登録などはいりません。GitHub アカウントがあれば、すぐに使えます。</p>
        </section>

        <section class="faq" id="faq" aria-labelledby="faq-h">
          <h2 id="faq-h">よくある質問</h2>
          <div class="qs">
            {FAQ.map((f) => (
              <details>
                <summary>{f.q}</summary>
                <p>{f.a}</p>
              </details>
            ))}
          </div>
        </section>

        <section class="close" aria-labelledby="close-h">
          <h2 id="close-h">まずは、1つのリポジトリから。</h2>
          <p>無料で使えます。</p>
          <Cta props={props} />
        </section>

        <footer>
          <p>© DeployCast</p>
        </footer>
      </div>
    </Layout>
  );
}
