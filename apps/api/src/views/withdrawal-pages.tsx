/**
 * 退会の画面（ADR 0017）。確認・受け付けた後・取り消しの3つ。
 * 文字の大きさと余白だけで分け、枠や色の面は使わない。退会のボタンだけ危険の色にする
 */
import { Layout } from "./layout.tsx";

const css = `
.wd h2{margin-top:56px;font-size:20px}
.wd ul{margin:0 0 16px;padding-left:1.3em}
.wd li{margin:0 0 6px}
.wd .date{font-size:22px;font-weight:700;margin:8px 0 24px}
button.danger{background:var(--danger)}
code{background:var(--hover);padding:2px 6px;border-radius:4px}
`;

/** 日本時間の日付（2027年1月6日） */
export function jaDate(iso: string): string {
  return new Date(iso).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "long", day: "numeric" });
}

const APP_INSTALLATIONS_URL = "https://github.com/settings/installations";

function AfterSteps() {
  return (
    <>
      <h2>ご自身で行うこと</h2>
      <ul>
        <li>
          <a href={APP_INSTALLATIONS_URL} target="_blank" rel="noopener">
            GitHub のアプリの設定
          </a>
          で、DeployCast を外す（組織に入れたときは、他のメンバーが使っていないか確かめてから）
        </li>
        <li>
          PC で <code>npx deploycast uninstall</code> を実行し、Claude Code・Codex・Antigravity の設定から外す
        </li>
      </ul>
    </>
  );
}

export function WithdrawPage(props: { csrf: string; purgeAfter: string }) {
  return (
    <Layout title="退会" css={css}>
      <div class="wd">
        <h1>退会する</h1>
        <p class="lead">退会すると、PC からの記録はすぐに止まります。3か月の間は、もう一度ログインすれば取り消せます。</p>

        <h2>すぐに止まること</h2>
        <ul>
          <li>接続しているすべての PC から、記録が送られなくなります</li>
          <li>ログインの状態が消え、すべての端末でログアウトします</li>
        </ul>

        <h2>3か月後に消えるもの</h2>
        <p class="date">{jaDate(props.purgeAfter)}</p>
        <p>GitHub のアカウントとのつながり、設定、接続していた PC の名前を消します。その後に同じ GitHub アカウントでログインすると、新しいアカウントになります。</p>

        <h2>残るもの</h2>
        <p>
          これまでの記録（AI の使用量・時間・やり直しの回数など）、アンケートの回答、リポジトリの情報は、見積もりの研究のために残します。研究の結果を公開するときは、あなたやリポジトリを特定できる形では出しません。
        </p>

        <AfterSteps />

        <form method="post" action="/account/withdraw">
          <input type="hidden" name="csrf" value={props.csrf} />
          <div class="actions">
            <button type="submit" class="danger">
              退会する
            </button>
            <a href="/settings">やめる</a>
          </div>
        </form>
      </div>
    </Layout>
  );
}

export function WithdrawnPage(props: { purgeAfter: string | null }) {
  return (
    <Layout title="退会を受け付けました" css={css}>
      <div class="wd">
        <h1>退会を受け付けました</h1>
        <p class="lead">PC からの記録は止まりました。ご利用ありがとうございました。</p>
        {props.purgeAfter !== null && (
          <p>
            {jaDate(props.purgeAfter)}までは、もう一度 GitHub でログインすると取り消せます。
          </p>
        )}
        <AfterSteps />
      </div>
    </Layout>
  );
}

export function RestorePage(props: { csrf: string; purgeAfter: string }) {
  return (
    <Layout title="退会の手続き中です" css={css}>
      <div class="wd">
        <h1>退会の手続き中です</h1>
        <p class="lead">取り消すと、これまでどおり使えます。PC は、もう一度 npx deploycast init でつなぎ直してください。</p>
        <p class="muted">取り消さなければ、次の日にアカウントとのつながりを消します。</p>
        <p class="date">{jaDate(props.purgeAfter)}</p>
        <form method="post" action="/account/restore">
          <input type="hidden" name="csrf" value={props.csrf} />
          <div class="actions">
            <button type="submit">退会を取り消す</button>
          </div>
        </form>
        <form method="post" action="/logout">
          <button type="submit" class="text">
            取り消さずにログアウト
          </button>
        </form>
      </div>
    </Layout>
  );
}
