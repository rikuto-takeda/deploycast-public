/** 閲覧専用の共有リンク（要件定義書 §4.4）：発行・失効の画面と、リンクを開いた人が見る画面 */
import type { DashboardData } from "../domain/dashboard-types.ts";
import type { ShareLink } from "../domain/share.ts";
import { jpDate, jpDay, type MoneyFormat, percent } from "./format.ts";
import { Footnote, Outlook, pageCss, Spent, TasksPage } from "./project-pages.tsx";

export const shareCss = `
.links{list-style:none;margin:0 0 48px;padding:0}
.links li{padding:20px 0;border-bottom:1px solid var(--line);display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px 24px;align-items:center}
.links input[type=text]{width:100%;height:44px;padding:0 12px;border:1px solid var(--line);border-radius:8px;font:inherit;font-size:14px;background:var(--bg);color:var(--text)}
.links .when{grid-column:1;color:var(--muted);font-size:13px;margin:0}
.links form{margin:0;grid-row:1 / span 2;grid-column:2}
.new-link{padding:32px 0 0;border-top:1px solid var(--line)}
.new-link label{display:flex;gap:10px;align-items:center;min-height:44px;margin:0 0 20px;cursor:pointer}
.new-link input[type=checkbox]{width:18px;height:18px;accent-color:var(--action)}
.pr-comment{margin-top:72px}
.pr-comment h2{font-size:22px;margin:0 0 8px}
.notice-box{color:var(--muted);font-size:14px;max-width:40em;margin:0 0 48px}
.shared-head{max-width:1040px;margin:0 auto;padding:48px 24px 0}
.shared-head .repo{font-size:15px;color:var(--muted);margin:0}
.page.shared-top{padding-bottom:0}
.progress-only{margin:0 0 96px}
.progress-only .big{font-size:64px;font-weight:700;line-height:1;margin:0 0 12px;letter-spacing:-.03em}
@media (max-width:720px){.links li{grid-template-columns:1fr}.links form{grid-row:auto;grid-column:1}.shared-head{padding:32px 16px 0}.progress-only .big{font-size:48px}}
`;

export function SharePage(props: {
  fullName: string;
  links: ShareLink[];
  baseUrl: string;
  createAction: string;
  revokeAction: (id: string) => string;
  csrf: string;
  created?: boolean;
  full?: boolean;
  prComment?: { on: boolean; action: string } | undefined;
}) {
  return (
    <div class="page">
      <h1 class="title">共有リンク</h1>
      <p class="lead">{props.fullName} の進み具合を、ログインしていない人にも見せられる閲覧専用のリンクです。</p>
      <p class="notice-box">
        リンクを知っている人は誰でも見られます。見せるのは、ここまでいくら・あといくら・あと何日と、機能の名前と状態です。金額を隠したリンクでは、金額を出さず、進み具合だけを見せます。不要になったら失効させてください。
      </p>
      {props.created === true && <p class="saved" role="status">リンクを作りました。</p>}
      {props.links.length === 0 ? (
        <p class="meta">まだリンクはありません。</p>
      ) : (
        <ul class="links">
          {props.links.map((l) => (
            <li>
              <input type="text" readonly value={l.token === null ? "（読み取れません。失効させて作り直してください）" : `${props.baseUrl}/s/${l.token}`} aria-label="共有リンク" onclick="this.select()" />
              <p class="when">
                {l.hideCost ? "金額を隠す" : "金額も見せる"}・{jpDate(l.createdAt)}に作成{l.lastViewedAt !== null ? `・最後に見られた日 ${jpDate(l.lastViewedAt)}` : ""}
              </p>
              <form method="post" action={props.revokeAction(l.id)}>
                <input type="hidden" name="csrf" value={props.csrf} />
                <button type="submit" class="text">
                  失効させる
                </button>
              </form>
            </li>
          ))}
        </ul>
      )}
      <form method="post" action={props.createAction} class="new-link">
        <input type="hidden" name="csrf" value={props.csrf} />
        <label>
          <input type="checkbox" name="hide_cost" value="1" /> 金額を隠す（進み具合だけを見せる）
        </label>
        <button type="submit">リンクを作る</button>
        {props.full === true && <p class="meta">有効なリンクが上限に達しています。使っていないリンクを失効させてください。</p>}
      </form>
      {props.prComment !== undefined && (
        <section class="new-link pr-comment" aria-labelledby="pr-h">
          <h2 id="pr-h">PR にコストのコメントを付ける</h2>
          <p class="notice-box">
            マージされた PR に、その PR の作業で使った AI の金額・作業時間・モデルの内訳をコメントします。リポジトリを見られる人には誰でも見えます。GitHub App に書き込みの権限（Pull requests・Issues の書き込み）が要ります。権限がないときは何もしません。
          </p>
          <form method="post" action={props.prComment.action}>
            <input type="hidden" name="csrf" value={props.csrf} />
            <input type="hidden" name="on" value={props.prComment.on ? "0" : "1"} />
            <p class="meta">今は{props.prComment.on ? "コメントを付けます" : "付けていません"}。</p>
            <button type="submit">{props.prComment.on ? "付けるのをやめる" : "コメントを付ける"}</button>
          </form>
        </section>
      )}
    </div>
  );
}

/** リンクを開いた人が見る画面。操作のボタンは出さない */
export function SharedView({ d, f, fullName, hideCost }: { d: DashboardData; f: MoneyFormat; fullName: string; hideCost: boolean }) {
  const total = d.progress.done + d.progress.open;
  const ratio = total === 0 ? 0 : d.progress.done / total;
  return (
    <>
      <div class="shared-head">
        <p class="repo">{fullName}・閲覧専用</p>
      </div>
      <div class="page shared-top">
        {hideCost ? (
          <section class="progress-only" aria-label="進み具合">
            <p class="meta">{jpDate(d.asOf)} 時点</p>
            <p class="big">{total === 0 ? "—" : percent(ratio)}</p>
            <p>{total === 0 ? "まだ機能の一覧がありません" : `全体の${percent(ratio)}が終わりました（${total}件の機能のうち${d.progress.done}件）`}</p>
            {total > 0 && (
              <div class="bar" role="progressbar" aria-valuenow={Math.round(ratio * 100)} aria-valuemin={0} aria-valuemax={100}>
                <span style={`width:${(ratio * 100).toFixed(1)}%`} />
              </div>
            )}
            {d.daysLeft.kind === "ok" && <p>このペースだと、約{d.daysLeft.value.calendarDays}日後（{jpDay(d.daysLeft.value.finishOn)}ごろ）に終わりそうです。</p>}
          </section>
        ) : (
          <>
            <Outlook d={d} f={f} />
            <Spent d={d} f={f} />
          </>
        )}
      </div>
      {d.tasks.length > 0 && <TasksPage d={d} f={f} hideCost={hideCost} title="機能の一覧" />}
      {!hideCost && d.tasks.length === 0 && (
        <div class="page">
          <Footnote />
        </div>
      )}
    </>
  );
}

export const sharedPageCss = pageCss + shareCss;
