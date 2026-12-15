/** リポジトリ一覧と設定（サイドバーの下段） */
import { PLAN_CHOICES, type SettingPlan, SUBSCRIPTION_LABEL, subscriptionPrice } from "@deploycast/shared";
import { jpDate, type MoneyFormat, percent } from "./format.ts";

export const accountCss = `

.repo-list{list-style:none;margin:0;padding:0}
.repo-list li{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:8px 32px;padding:20px 0;border-bottom:1px solid var(--line);align-items:center}
.repo-list a.name{font-size:20px;font-weight:700;color:var(--text);text-decoration:none;overflow-wrap:anywhere}
.repo-list a.name:hover{text-decoration:underline}
.repo-list .stat{color:var(--muted);font-size:14px;text-align:right}
.repo-list .stat b{color:var(--text);font-size:16px}
.repo-list .hidden-note{display:block;color:var(--muted);font-size:13px;margin-top:4px}
.repo-list li.off a.name{color:var(--muted)}
.repo-list form{margin:0}
.repo-list button.text{padding:10px 0;min-height:44px;white-space:nowrap}
.add{margin-top:32px}
.settings section{padding:40px 0;border-top:1px solid var(--line)}
.settings section:first-of-type{border-top:0;padding-top:0}
.settings h2{font-size:22px;margin:0 0 8px}
.settings .help{color:var(--muted);font-size:14px;margin:0 0 20px;max-width:40em}
fieldset{border:0;margin:0 0 20px;padding:0}
legend{font-weight:700;margin:0 0 8px;padding:0}
.choice{display:flex;gap:24px;flex-wrap:wrap}
.choice label{display:flex;align-items:center;gap:8px;min-height:44px;cursor:pointer}
.choice input{width:18px;height:18px;accent-color:var(--action)}
.choice input[type=number]{width:140px;height:44px;padding:0 12px;border:1px solid var(--line);border-radius:8px;font:inherit;font-variant-numeric:tabular-nums}
.choice input[type=number]:focus-visible{outline:3px solid var(--action);outline-offset:1px}
.choice + button{margin-top:24px}
.subs{list-style:none;margin:0 0 32px;padding:0;max-width:640px}
.subs li{display:flex;justify-content:space-between;align-items:center;gap:16px;padding:14px 0;border-bottom:1px solid var(--line)}
.subs li div:first-child{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 12px}
.subs .price,.subs .period{color:var(--muted);font-size:14px}
.subs .ops{display:flex;align-items:center;gap:8px;flex:none}
.subs button.secondary{background:none;border:1px solid var(--line);color:var(--text);min-height:40px;padding:0 14px;font-size:14px}
.subs button.link{background:none;border:0;color:var(--muted);text-decoration:underline;min-height:40px;padding:0 6px;font-size:14px}
.subs-empty{color:var(--muted);margin:0 0 32px}
.sub-add{display:flex;flex-direction:column;gap:16px;max-width:520px}
.sub-add h3{font-size:16px;margin:0}
.sub-add label{display:flex;flex-direction:column;gap:6px;font-size:14px}
.sub-add label > span:first-child{color:var(--muted)}
.sub-add select,.sub-add input{height:44px;padding:0 10px;border:1px solid var(--line);border-radius:8px;font:inherit;font-size:16px;background:var(--bg);color:var(--text)}
.sub-add .amount{display:flex;gap:8px}
.sub-add .amount input{width:160px;font-variant-numeric:tabular-nums}
.sub-add button[type=submit]{align-self:flex-start}
.rate-now{color:var(--muted);font-size:14px;margin:0 0 24px;max-width:40em}
.devices{list-style:none;margin:0;padding:0}
.devices li{display:flex;justify-content:space-between;align-items:center;gap:16px;padding:14px 0;border-bottom:1px solid var(--line)}
.devices .when{color:var(--muted);font-size:14px}
.saved{color:var(--muted);font-size:14px;margin:12px 0 0}
.field{display:block;margin:0 0 16px;max-width:560px}
.field span{display:block;font-weight:700;margin:0 0 8px}
.field input{width:100%;height:44px;padding:0 12px;border:1px solid var(--line);border-radius:8px;font:inherit;background:var(--bg);color:var(--text)}
.field input:focus-visible{outline:3px solid var(--action);outline-offset:1px}
.inline-form{margin:8px 0 0}
@media (max-width:720px){.repo-list li{grid-template-columns:1fr;gap:4px}.repo-list .stat{text-align:left}.repo-list button.text{width:auto;text-align:left}}
`;

export interface RepoSummary {
  fullName: string;
  href: string;
  /** サイドバーに出しているか */
  inSidebar: boolean;
  /** サイドバーへの表示・非表示の切り替えの送り先 */
  sidebarAction: string;
  /** 終わったタスクの割合（タスクがなければ null） */
  progress: number | null;
  remainingMicro: number | null;
}

export function ReposPage({ repos, f, addUrl, csrf }: { repos: RepoSummary[]; f: MoneyFormat; addUrl: string; csrf: string }) {
  return (
    <div class="page">
      <h1 class="title">リポジトリ</h1>
      <p class="lead">記録しているリポジトリです。サイドバーに出すものを選べます。外しても記録は消えません。</p>
      <ul class="repo-list">
        {repos.map((r) => (
          <li class={r.inSidebar ? undefined : "off"}>
            <span>
              <a class="name" href={r.href}>
                {r.fullName}
              </a>
              {!r.inSidebar && <span class="hidden-note">サイドバーに出していません</span>}
            </span>
            <span class="stat">
              {r.progress === null ? (
                "まだタスクがありません"
              ) : (
                <>
                  <b>{percent(r.progress)}</b> 完了
                  {r.remainingMicro !== null && (
                    <>
                      ・あと<b>{f.approx(r.remainingMicro)}</b>
                    </>
                  )}
                </>
              )}
            </span>
            <form method="post" action={r.sidebarAction}>
              <input type="hidden" name="csrf" value={csrf} />
              <input type="hidden" name="show" value={r.inSidebar ? "0" : "1"} />
              <button type="submit" class="text" aria-label={`${r.fullName} を${r.inSidebar ? "サイドバーから外す" : "サイドバーに出す"}`}>
                {r.inSidebar ? "サイドバーから外す" : "サイドバーに出す"}
              </button>
            </form>
          </li>
        ))}
      </ul>
      <p class="add">
        <a href={addUrl}>記録するリポジトリを選び直す</a>
      </p>
    </div>
  );
}

export interface Device {
  id: string;
  name: string;
  lastUsedAt: string | null;
}

/** 登録したサブスク（ADR 0026） */
export interface SubscriptionItem {
  id: number;
  service: "claude" | "chatgpt";
  /** プランの名前、または custom */
  plan: string;
  custom: { amount: number; currency: "USD" | "JPY" } | null;
  startMonth: string | null;
  endMonth: string | null;
}

export interface SubscriptionSettings {
  /** PC から自動で読み取ったプラン（ツールごと） */
  detected: { tool: "claude-code" | "codex"; plan: SettingPlan | null }[];
  items: SubscriptionItem[];
  addAction: string;
  /** 登録ごとの操作の送り先（end：解約した ／ delete：登録の間違いで削除） */
  itemAction: (id: number, op: "end" | "delete") => string;
  message?: "saved" | "error" | "ended" | "deleted" | undefined;
}

const TOOL_LABEL = { "claude-code": "Claude Code", codex: "Codex" } as const;
const SERVICE_LABEL = { claude: "Claude", chatgpt: "ChatGPT" } as const;
const SERVICE_PLANS = { claude: PLAN_CHOICES["claude-code"], chatgpt: PLAN_CHOICES.codex } as const;

function usdText(micro: number | null): string {
  return micro === null ? "" : `月 $${(micro / 1_000_000).toLocaleString("en-US")}`;
}

const monthText = (m: string) => `${m.slice(0, 4)}年${Number(m.slice(5, 7))}月`;

function itemName(i: SubscriptionItem): string {
  return i.plan === "custom" ? `${SERVICE_LABEL[i.service]}（月額を入力）` : (SUBSCRIPTION_LABEL[i.plan as SettingPlan] ?? i.plan);
}

function itemPrice(i: SubscriptionItem, month: string): string {
  if (i.custom !== null) return i.custom.currency === "JPY" ? `月 ¥${i.custom.amount.toLocaleString("ja-JP")}` : `月 $${i.custom.amount.toLocaleString("en-US")}`;
  return usdText(subscriptionPrice(i.plan as SettingPlan, month));
}

function itemPeriod(i: SubscriptionItem): string {
  if (i.startMonth === null && i.endMonth === null) return "契約中";
  if (i.endMonth === null) return `${monthText(i.startMonth as string)}から契約中`;
  return `${i.startMonth === null ? "" : `${monthText(i.startMonth)}から`}${monthText(i.endMonth)}まで（解約済み）`;
}

function SubscriptionSection({ s, csrf }: { s: SubscriptionSettings; csrf: string }) {
  const month = new Date().toISOString().slice(0, 7);
  const detected = s.detected
    .map((d) => `${TOOL_LABEL[d.tool]}は${d.plan === null ? "まだ読み取れていません" : SUBSCRIPTION_LABEL[d.plan]}`)
    .join("、");
  return (
    <section aria-labelledby="sub-h">
      <h2 id="sub-h">サブスクの料金</h2>
      <p class="help">
        契約している AI のサブスクを登録すると、API の料金で換算した金額と比べて、節約できた金額を出します。
        Claude と ChatGPT の両方や、同じサービスを2つ契約しているときは、それぞれ追加してください。登録がないサービスは、PC から自動で読み取ったプランで比べます。
      </p>
      <p class="rate-now">PC から読み取ったプラン：{detected}。</p>

      {s.items.length === 0 ? (
        <p class="subs-empty">まだ登録していません。</p>
      ) : (
        <ul class="subs">
          {s.items.map((i) => (
            <li>
              <div>
                <strong>{itemName(i)}</strong>
                <span class="price">{itemPrice(i, month)}</span>
                <span class="period">{itemPeriod(i)}</span>
              </div>
              <div class="ops">
                {i.endMonth === null && (
                  <form method="post" action={s.itemAction(i.id, "end")}>
                    <input type="hidden" name="csrf" value={csrf} />
                    <button type="submit" class="secondary">解約した</button>
                  </form>
                )}
                <form method="post" action={s.itemAction(i.id, "delete")}>
                  <input type="hidden" name="csrf" value={csrf} />
                  <button type="submit" class="link">削除</button>
                </form>
              </div>
            </li>
          ))}
        </ul>
      )}

      <form method="post" action={s.addAction} class="sub-add">
        <input type="hidden" name="csrf" value={csrf} />
        <h3>サブスクを追加する</h3>
        <label>
          <span>プラン</span>
          <select name="plan" required>
            {(["claude", "chatgpt"] as const).map((sv) => (
              <optgroup label={SERVICE_LABEL[sv]}>
                {SERVICE_PLANS[sv].map((p) => (
                  <option value={`${sv}:${p}`}>
                    {SUBSCRIPTION_LABEL[p]}（{usdText(subscriptionPrice(p, month))}）
                  </option>
                ))}
                <option value={`${sv}:custom`}>{SERVICE_LABEL[sv]}のほかのプラン（月額を入れる）</option>
              </optgroup>
            ))}
          </select>
        </label>
        <label>
          <span>月額（「月額を入れる」を選んだとき）</span>
          <span class="amount">
            <input type="number" name="amount" min="0" max="10000000" step="any" inputmode="decimal" aria-label="月額" />
            <select name="currency" aria-label="通貨">
              <option value="JPY">円</option>
              <option value="USD">ドル</option>
            </select>
          </span>
        </label>
        <label>
          <span>いつから（任意。入れなければ、これまでのすべての月で比べます）</span>
          <input type="month" name="start" />
        </label>
        <button type="submit">追加する</button>
        {s.message === "saved" && <p class="saved" role="status">追加しました。</p>}
        {s.message === "ended" && <p class="saved" role="status">今月までの契約として記録しました。</p>}
        {s.message === "deleted" && <p class="saved" role="status">削除しました。</p>}
        {s.message === "error" && (
          <p class="error" role="alert">
            「月額を入れる」を選んだときは、0以上の月額を入れてください。
          </p>
        )}
      </form>
    </section>
  );
}

export function SettingsPage(props: {
  f: MoneyFormat;
  devices: Device[];
  githubLogin: string;
  /** 金額の表示の保存先 */
  action: string;
  /** PC の接続解除の送り先（末尾に /:id/revoke を付ける） */
  devicesAction: string;
  csrf: string;
  saved?: boolean;
  /** 時給（任意入力。ADR 0010 §2）。未入力なら null */
  hourlyRate: { amount: number; currency: "USD" | "JPY" } | null;
  hourlyAction: string;
  hourlySaved?: boolean;
  /** 週次サマリー（Slack）。フェーズ4 */
  notify?: { slackConfigured: boolean; weekly: boolean; action: string; testAction: string; message?: string | undefined } | undefined;
  /** 運営者のときだけ：運営者の画面（研究データ・AI の利用料） */
  adminUsagePath?: string | undefined;
  /** サブスクの料金（ADR 0022） */
  subscription?: SubscriptionSettings | undefined;
  /** アンケートの答え（答え直せる。履歴を残す） */
}) {
  const { pref } = props.f;
  return (
    <div class="page settings">
      <h1 class="title">設定</h1>
      <p class="lead">表示のしかたと、このアカウントにつながっているPCを管理します。</p>

      <section aria-labelledby="cur-h">
        <h2 id="cur-h">金額の表示</h2>
        <p class="help">金額はAIの利用量をAPI料金で換算したものです。</p>
        <form method="post" action={props.action}>
          <input type="hidden" name="csrf" value={props.csrf} />
          <fieldset>
            <legend>通貨</legend>
            <div class="choice">
              <label>
                <input type="radio" name="currency" value="USD" checked={pref.code === "USD"} /> ドル（$）
              </label>
              <label>
                <input type="radio" name="currency" value="JPY" checked={pref.code === "JPY"} /> 円（¥）
              </label>
            </div>
          </fieldset>
          <p class="rate-now">
            {pref.rateDate === null
              ? `為替レートを取得できていないため、仮に1ドル＝${pref.jpyPerUsd}円で計算しています。`
              : `円で表示するときは、1ドル＝${pref.jpyPerUsd.toLocaleString("ja-JP", { maximumFractionDigits: 2 })}円で計算しています（${jpDate(pref.rateDate)}の参考レート。毎日自動で更新されます）。`}
          </p>
          <button type="submit">保存する</button>
          {props.saved === true && <p class="saved" role="status">保存しました。</p>}
        </form>
      </section>

      {props.subscription !== undefined && <SubscriptionSection s={props.subscription} csrf={props.csrf} />}

      <section aria-labelledby="rate-h">
        <h2 id="rate-h">あなたの時給（任意）</h2>
        <p class="help">
          レビューや手直しなど、人が作業した時間を金額に換算するために使います。「コストと進み具合」で、AI の料金に監督の時間（時間 × 時給）を足して見るときに使います。入れなければ、監督の時間は時間のまま出します。
        </p>
        <form method="post" action={props.hourlyAction}>
          <input type="hidden" name="csrf" value={props.csrf} />
          <div class="choice">
            <label>
              1時間あたり{" "}
              <input type="number" name="amount" min="0" max="1000000" step="any" inputmode="decimal" value={props.hourlyRate === null ? "" : String(props.hourlyRate.amount)} />
            </label>
            <label>
              <input type="radio" name="currency" value="JPY" checked={props.hourlyRate?.currency !== "USD"} /> 円
            </label>
            <label>
              <input type="radio" name="currency" value="USD" checked={props.hourlyRate?.currency === "USD"} /> ドル
            </label>
          </div>
          <button type="submit">保存する</button>
          {props.hourlySaved === true && <p class="saved" role="status">保存しました。</p>}
        </form>
      </section>

      {props.notify !== undefined && (
        <section aria-labelledby="notify-h">
          <h2 id="notify-h">週次サマリー（Slack）</h2>
          <p class="help">
            毎週月曜日に、リポジトリごとの今週の金額・あといくら・終わった機能の数を Slack に送ります。送るのは数字とリポジトリの名前だけで、機能の名前は送りません。Slack の「Incoming Webhook」の URL を入れてください。
          </p>
          <form method="post" action={props.notify.action}>
            <input type="hidden" name="csrf" value={props.csrf} />
            <label class="field">
              <span>Webhook の URL{props.notify.slackConfigured ? "（設定済み。変えるときだけ入れる）" : ""}</span>
              <input type="url" name="slack_url" placeholder="https://hooks.slack.com/services/..." autocomplete="off" />
            </label>
            <div class="choice">
              <label>
                <input type="checkbox" name="weekly" value="1" checked={props.notify.weekly} /> 毎週送る
              </label>
              {props.notify.slackConfigured && (
                <label>
                  <input type="checkbox" name="remove" value="1" /> URL を消す
                </label>
              )}
            </div>
            <button type="submit">保存する</button>
          </form>
          {props.notify.slackConfigured && (
            <form method="post" action={props.notify.testAction} class="inline-form">
              <input type="hidden" name="csrf" value={props.csrf} />
              <button type="submit" class="text">
                今すぐテスト送信する
              </button>
            </form>
          )}
          {props.notify.message !== undefined && (
            <p class="saved" role="status">
              {props.notify.message}
            </p>
          )}
        </section>
      )}

      <section aria-labelledby="dev-h">
        <h2 id="dev-h">接続しているPC</h2>
        <p class="help">
          npx deploycast init で接続したPCです。使わなくなったPCは、接続を解除してください。そのPCからは記録が送られなくなります。<a href="/connect">PC のつなぎ方</a>
        </p>
        {props.devices.length === 0 ? (
          <p class="help">
            まだ接続しているPCはありません。<a href="/connect">PC のつなぎ方</a>
          </p>
        ) : (
          <ul class="devices">
            {props.devices.map((d) => (
              <li>
                <span>
                  {d.name}
                  <br />
                  <span class="when">{d.lastUsedAt === null ? "まだ記録が届いていません" : `最後の記録 ${jpDate(d.lastUsedAt)}`}</span>
                </span>
                <form method="post" action={`${props.devicesAction}/${d.id}/revoke`}>
                  <input type="hidden" name="csrf" value={props.csrf} />
                  <button type="submit" class="text">
                    接続を解除
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>

      {props.adminUsagePath !== undefined && (
        <section aria-labelledby="admin-h">
          <h2 id="admin-h">運営者</h2>
          <p class="help">研究データ（見積もりと実績）と、DeployCast が払っている AI の利用料を確認できます。</p>
          <a href={props.adminUsagePath}>運営者の画面を開く</a>
        </section>
      )}

      <section aria-labelledby="acc-h">
        <h2 id="acc-h">アカウント</h2>
        <p class="help">GitHub の {props.githubLogin} でログインしています。</p>
        <form method="post" action="/logout">
          <button type="submit" class="text">
            ログアウト
          </button>
        </form>
        <p class="help">
          <a href="/account/withdraw">退会する</a>
        </p>
      </section>
    </div>
  );
}

export const chooseCss = `
.choose .lead{max-width:36em}
.choose-list{list-style:none;margin:32px 0 0;padding:0;border-top:1px solid var(--line)}
.choose-list li{border-bottom:1px solid var(--line)}
.choose-list label{display:flex;align-items:center;gap:16px;min-height:60px;padding:8px 0;cursor:pointer}
.choose-list input{flex:none;width:20px;height:20px;accent-color:var(--action)}
.choose-list .repo{min-width:0;overflow-wrap:anywhere}
.choose-list .owner{color:var(--muted)}
.choose-list .name{font-size:18px;font-weight:700;color:var(--text)}
.choose .note{color:var(--muted);font-size:14px;margin:16px 0 0;max-width:40em}
.choose form .button{margin-top:32px}
.choose .elsewhere{margin-top:96px;max-width:40em}
.choose .elsewhere + .elsewhere{margin-top:56px}
.choose .elsewhere h2{font-size:18px;margin:0 0 8px}
.choose .elsewhere p{color:var(--muted);font-size:14px;margin:0 0 12px}
.choose .steps{margin:32px 0;padding-left:1.4em;max-width:36em;line-height:1.8}
.choose .steps li{margin:0 0 8px}
.choose .message{margin:24px 0 0;font-weight:700}
.choose .all{display:flex;align-items:center;gap:16px;min-height:60px;margin:32px 0 0;cursor:pointer;font-weight:700}
.choose .all input{flex:none;width:20px;height:20px;accent-color:var(--action)}
.choose .all .count{color:var(--muted);font-weight:400;font-size:14px}
.choose .all[hidden]{display:none}
.choose .group{margin-top:48px}
.choose .group h2{font-size:16px;margin:0;color:var(--muted);font-weight:600}
.choose .group .choose-list{margin-top:12px}
.choose .ask{margin:0 0 16px}
.choose .ask code{font-family:inherit;font-size:14px;line-height:1.7;white-space:pre-wrap}
@media (max-width:720px){.choose form .button{width:100%}.choose .elsewhere{margin-top:64px}}
`;

export interface ChoosableRepo {
  githubRepoId: number;
  fullName: string;
  chosen: boolean;
}

/**
 * 記録するリポジトリを選ぶページ（要件定義書 §4.6）。
 * repos が null：App をまだ入れていない（GitHub へ案内する）。空の配列：入れたが、アクセスできるリポジトリがない。
 * GitHub の設定画面（インストール済みのとき）には「一時停止」「アンインストール」が並ぶので、
 * そこへのリンクは、GitHub 側で許可するリポジトリを絞っている人（limited）にだけ、触る場所を添えて出す
 */
export function ChooseReposPage(props: {
  repos: ChoosableRepo[] | null;
  limited: boolean;
  /** GitHub 側で「すべてのリポジトリ」を許可しているインストールがある（AI の開発を始めたリポジトリを自動で足す。ADR 0031） */
  autoAdd?: boolean;
  /** 自分の GitHub のログイン名（自分のリポジトリと、共有されているリポジトリを分ける） */
  selfLogin: string;
  /** 持ち主に App を入れてもらう頼みの文面（コピーして送る） */
  ownerRequest: string;
  /** App を入れる先（組織）を選ぶ GitHub の画面 */
  orgInstallUrl: string;
  action: string;
  installUrl: string;
  csrf: string;
  message?: string | undefined;
}) {
  if (props.repos === null) {
    return (
      <div class="page choose">
        <h1 class="title">GitHub とつなぎましょう</h1>
        <p class="lead">DeployCast が Issue や PR の動きを読めるように、GitHub に DeployCast を入れます。</p>
        <ol class="steps">
          <li>次の GitHub の画面で、何も変えずに緑の「Install」を押します。</li>
          <li>DeployCast に戻ってきたら、記録するリポジトリをここで選びます。</li>
        </ol>
        <a class="button" href={props.installUrl}>
          GitHub へ進む
        </a>
        {props.message !== undefined && <p class="message">{props.message}</p>}
        <p class="note">
          読むのは Issue や PR の動きと数値だけで、ソースコードは読みません。GitHub の側でも許可するリポジトリを絞りたいときは、「Only select
          repositories」を選んでください。
        </p>
      </div>
    );
  }
  const self = props.selfLogin.toLowerCase();
  const mine = (props.repos ?? []).filter((r) => r.fullName.split("/")[0] === self);
  const shared = (props.repos ?? []).filter((r) => r.fullName.split("/")[0] !== self);
  const groups = [
    { key: "mine", label: "あなたのリポジトリ", repos: mine },
    { key: "shared", label: "共有されているリポジトリ（組織・ほかの人）", repos: shared },
  ].filter((g) => g.repos.length > 0);
  return (
    <div class="page choose">
      <h1 class="title">記録するリポジトリ</h1>
      <p class="lead">チェックしたリポジトリだけ、AI のコストと進み具合を記録します。</p>
      {props.message !== undefined && <p class="message">{props.message}</p>}
      {props.repos.length === 0 ? (
        <p class="note">DeployCast に読み取りを許可したリポジトリが、まだありません。</p>
      ) : (
        <form method="post" action={props.action}>
          <input type="hidden" name="csrf" value={props.csrf} />
          {/* すべて選ぶ・外す（スクリプトが動くときだけ出す） */}
          <label class="all" hidden>
            <input type="checkbox" data-all />
            <span>
              すべて選ぶ <span class="count" data-count></span>
            </span>
          </label>
          {groups.map((g) => (
            <section class="group" aria-labelledby={`g-${g.key}`}>
              <h2 id={`g-${g.key}`}>{g.label}</h2>
              <ul class="choose-list">
                {g.repos.map((r) => {
                  const slash = r.fullName.indexOf("/");
                  return (
                    <li>
                      <label>
                        <input type="checkbox" name="repo" value={String(r.githubRepoId)} checked={r.chosen} />
                        <span class="repo">
                          <span class="owner">{r.fullName.slice(0, slash + 1)}</span>
                          <span class="name">{r.fullName.slice(slash + 1)}</span>
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          <p class="note">チェックを外すと、そこから先の記録をやめます。それまでの記録は消えません。</p>
          {props.autoAdd === true && (
            <p class="note">新しいリポジトリは、PC で Claude Code・Codex・Antigravity を使い始めると、自動でここに加わり記録を始めます。外したリポジトリは自動では戻しません。</p>
          )}
          <button type="submit" class="button">
            保存する
          </button>
          <script dangerouslySetInnerHTML={{ __html: SELECT_ALL_SCRIPT }} />
        </form>
      )}
      <section class="elsewhere" aria-labelledby="others-h">
        <h2 id="others-h">組織やほかの人のリポジトリが出ないとき</h2>
        <p>
          ここに出るのは、持ち主（組織なら管理者）が DeployCast を入れたリポジトリだけです。持ち主が入れると、共有されているあなたの一覧にも自動で出ます。次の文面を持ち主に送ってください。
        </p>
        <div class="cmd ask">
          <code>{props.ownerRequest}</code>
          <button type="button" data-copy={props.ownerRequest} aria-label="頼みの文面をコピー">
            コピー
          </button>
        </div>
        <p>組織の管理者なら、自分で入れられます。組織のメンバーなら、同じ画面から管理者に入れてもらうよう申請できます。</p>
        <a href={props.orgInstallUrl}>GitHub で組織に DeployCast を入れる</a>
        <script dangerouslySetInnerHTML={{ __html: COPY_SCRIPT }} />
      </section>
      {props.limited && (
        <section class="elsewhere" aria-labelledby="elsewhere-h">
          <h2 id="elsewhere-h">ここにないリポジトリ</h2>
          <p>
            GitHub で、DeployCast に読み取りを許可するリポジトリを絞っています。許可していないリポジトリは、ここに出ません。
          </p>
          <p>
            足すときは、GitHub の画面の「リポジトリへのアクセス」でリポジトリを選び、「保存」を押してください。そのほかの項目は変えなくて大丈夫です。
          </p>
          <a href={props.installUrl}>GitHub で許可するリポジトリを足す</a>
        </section>
      )}
    </div>
  );
}

/** 記録するリポジトリの「すべて選ぶ」。一部だけ選んでいるときは中間の表示にし、選んだ数を出す */
const SELECT_ALL_SCRIPT = `(function(){
  var all=document.querySelector("input[data-all]");if(!all)return;
  var boxes=[].slice.call(document.querySelectorAll(".choose-list input[name=repo]"));
  if(boxes.length<2)return;
  var count=document.querySelector("[data-count]");
  function sync(){
    var n=boxes.filter(function(b){return b.checked;}).length;
    all.checked=n===boxes.length;all.indeterminate=n>0&&n<boxes.length;
    count.textContent="（"+boxes.length+"件中 "+n+"件）";
  }
  all.addEventListener("change",function(){boxes.forEach(function(b){b.checked=all.checked;});sync();});
  boxes.forEach(function(b){b.addEventListener("change",sync);});
  all.closest("label").hidden=false;sync();
})();`;

export const connectCss = `
.connect .lead{max-width:36em}
.os{display:flex;gap:0;margin:48px 0 0;border:0;padding:0}
.os legend{font-size:14px;color:var(--muted);font-weight:400;margin:0 0 12px;padding:0}
.os label{display:inline-flex;align-items:center;min-height:44px;padding:0 20px;border:1px solid var(--line);cursor:pointer;font-weight:600}
.os label:first-of-type{border-radius:8px 0 0 8px}
.os label:last-of-type{border-radius:0 8px 8px 0;border-left:0}
.os input{position:absolute;opacity:0;pointer-events:none}
.os input:checked + span{color:var(--action)}
.os label:has(input:checked){border-color:var(--action);box-shadow:inset 0 0 0 1px var(--action)}
.os label:has(input:focus-visible){outline:3px solid var(--action);outline-offset:2px}
.os-body{display:none;margin:32px 0 0;max-width:40em}
.connect:has(#os-mac:checked) .os-body.mac,.connect:has(#os-win:checked) .os-body.win{display:block}
.os-body ol{margin:0;padding-left:1.4em;line-height:1.8}
.os-body li{margin:0 0 20px}
.os-body kbd{font:inherit;font-size:14px;padding:1px 6px;border:1px solid var(--line);border-radius:4px}
.cmd{display:flex;align-items:center;gap:12px;margin:8px 0 0;padding:12px 12px 12px 16px;background:var(--hover);border-radius:8px}
.cmd code{flex:1;min-width:0;font-size:16px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow-wrap:anywhere}
.cmd button{flex:none;width:auto;min-height:40px;padding:8px 16px;font-size:14px}
.connect .note{color:var(--muted);font-size:14px;margin:8px 0 0}
.connect .next{margin:64px 0 0}
.connect .next p{margin:0 0 16px}
.connect .done-note{margin:48px 0 0;font-size:18px;font-weight:700}
@media (max-width:720px){.os{margin-top:32px}.cmd{flex-wrap:wrap}.cmd button{width:100%}}
`;

export const COPY_SCRIPT = `(function(){
  var w=/Windows/i.test(navigator.userAgent);
  if(w){var r=document.getElementById("os-win");if(r)r.checked=true;}
  document.querySelectorAll("button[data-copy]").forEach(function(b){
    b.addEventListener("click",function(){
      var t=b.getAttribute("data-copy");
      var done=function(){var o=b.textContent;b.textContent="コピーしました";setTimeout(function(){b.textContent=o;},2000);};
      if(navigator.clipboard){navigator.clipboard.writeText(t).then(done,function(){});}
    });
  });
})();`;

export function Command({ text }: { text: string }) {
  return (
    <div class="cmd">
      <code>{text}</code>
      <button type="button" data-copy={text} aria-label={`${text} をコピー`}>
        コピー
      </button>
    </div>
  );
}

/**
 * PC をつなぐ案内（リポジトリを選んだあと、ダッシュボードの前）。ターミナルで npx deploycast init を1回実行してもらう。
 * Mac と Windows で開くアプリとコマンドを分ける。Windows の PowerShell では npx（npx.ps1）がスクリプトの実行の制限で止まることがあるので npx.cmd にする
 */
export function ConnectPcPage(props: { devices: number; nextPath: string }) {
  return (
    <div class="page connect">
      <h1 class="title">PC をつなぎましょう</h1>
      <p class="lead">
        AI のコストは、あなたの PC の Claude Code・Codex・Antigravity から記録します。ターミナルで、次のコマンドを1回だけ実行してください。
      </p>

      <fieldset class="os">
        <legend>お使いの PC</legend>
        <label>
          <input type="radio" name="os" id="os-mac" checked />
          <span>Mac</span>
        </label>
        <label>
          <input type="radio" name="os" id="os-win" />
          <span>Windows</span>
        </label>
      </fieldset>

      <div class="os-body mac">
        <ol>
          <li>
            「ターミナル」を開きます。<kbd>⌘</kbd> + <kbd>スペース</kbd> を押し、「ターミナル」と入力して <kbd>return</kbd>。
          </li>
          <li>
            次のコマンドを貼り付けて、<kbd>return</kbd> を押します。
            <Command text="npx deploycast init" />
          </li>
          <li>ブラウザが開いたら、「このPCを接続」を押します。</li>
        </ol>
      </div>

      <div class="os-body win">
        <ol>
          <li>
            「PowerShell」を開きます。スタートメニューで「PowerShell」と入力して <kbd>Enter</kbd>。
          </li>
          <li>
            次のコマンドを貼り付けて、<kbd>Enter</kbd> を押します。
            <Command text="npx.cmd deploycast init" />
          </li>
          <li>ブラウザが開いたら、「このPCを接続」を押します。</li>
        </ol>
      </div>

      <p class="note">
        Node.js（20以上）が必要です。「コマンドが見つからない」「認識されていません」と出たら、<a href="https://nodejs.org/ja">nodejs.org</a> から LTS 版を入れてから、もう一度実行してください。
      </p>

      {props.devices > 0 && (
        <p class="done-note">つながっている PC が {props.devices} 台あります。別の PC でも使うときは、その PC で同じコマンドを実行してください。</p>
      )}
      <div class="next">
        <p class="note">つないだら、Claude Code・Codex・Antigravity をいつもどおり使うだけで記録されます。</p>
        <a class="button" href={props.nextPath}>
          ダッシュボードへ進む
        </a>
      </div>
      <script dangerouslySetInnerHTML={{ __html: COPY_SCRIPT }} />
    </div>
  );
}
