/**
 * 問い合わせのページ（要件定義書 §4.6）。ヘッダーの「お問い合わせ」から開く。
 * 種類を1つ選び、内容を書いて送る。届くのは運営者だけ。選択肢は行全体を押せるようにする（スマホで押しやすく）
 */
import { INQUIRY_BODY_MAX, INQUIRY_CATEGORIES } from "../domain/inquiries.ts";
import { type HeaderAccount, Layout } from "./layout.tsx";

const css = `
.back{display:inline-flex;align-items:center;gap:6px;min-height:44px;margin:-24px 0 16px;color:var(--muted);font-size:14px;text-decoration:none}
.back:hover{color:var(--text);text-decoration:underline}
.back:focus-visible{outline:3px solid var(--action);outline-offset:2px;border-radius:4px}
.contact-form{margin-top:40px}
.contact-form fieldset{border:0;margin:0 0 40px;padding:0;min-width:0}
.contact-form legend,.contact-form .field-label{display:block;font-size:17px;font-weight:700;padding:0;margin:0 0 12px}
.contact-form .opt{display:flex;align-items:center;gap:14px;min-height:56px;padding:0 4px;border-bottom:1px solid var(--line);cursor:pointer}
.contact-form .opt:first-of-type{border-top:1px solid var(--line)}
.contact-form .opt:hover{background:var(--hover)}
.contact-form .opt input{width:20px;height:20px;margin:0;accent-color:var(--action);flex:none}
.contact-form .opt .note{color:var(--muted);font-size:14px;margin-left:auto;text-align:right}
.contact-form .opt:has(input:checked){font-weight:700}
.contact-form .opt:has(input:focus-visible){outline:3px solid var(--action);outline-offset:-3px}
.contact-form textarea{display:block;width:100%;min-height:200px;padding:12px 14px;border:1px solid var(--line);border-radius:8px;font:inherit;font-size:16px;line-height:1.7;resize:vertical;background:var(--bg);color:var(--text)}
.contact-form textarea:focus-visible{outline:3px solid var(--action);outline-offset:1px}
.contact-form .hint{color:var(--muted);font-size:14px;margin:8px 0 0}
.contact-form .actions{margin-top:32px}
.sent{margin:40px 0 0;padding-top:24px;border-top:1px solid var(--line)}
.sent h2{margin:0 0 8px;font-size:20px}
@media (max-width:480px){.contact-form .opt .note{display:none}}
`;

export type ContactError = "category" | "body" | "long" | "limit";

const ERRORS: Record<ContactError, string> = {
  category: "種類を選んでください。",
  body: "内容を書いてください。",
  long: `内容は${INQUIRY_BODY_MAX.toLocaleString("ja-JP")}文字までにしてください。`,
  limit: "今日はこれ以上送れません。明日もう一度送ってください。",
};

export function ContactPage(props: {
  account: HeaderAccount;
  csrf: string;
  /** どの画面から開いたか（サイト内のパス） */
  page: string | null;
  values?: { category?: string; body?: string };
  error?: ContactError;
  sent?: boolean;
}) {
  return (
    <Layout title="お問い合わせ" css={css} account={props.account}>
      <a class="back" href="/dashboard">
        <span aria-hidden="true">←</span>ダッシュボードに戻る
      </a>
      <h1>お問い合わせ</h1>
      <p class="lead">不具合や、ほしい機能、困っていることを教えてください。届くのは DeployCast の運営者だけです。</p>
      {props.sent === true && (
        <section class="sent" role="status">
          <h2>送りました</h2>
          <p>ありがとうございます。内容を確かめて、改善に使います。</p>
        </section>
      )}
      {props.sent !== true && (
        <form class="contact-form" method="post" action="/contact">
          <input type="hidden" name="csrf" value={props.csrf} />
          {props.page !== null && <input type="hidden" name="page" value={props.page} />}
          {props.error !== undefined && (
            <p class="error" role="alert">
              {ERRORS[props.error]}
            </p>
          )}
          <fieldset>
            <legend>種類</legend>
            {INQUIRY_CATEGORIES.map((c) => (
              <label class="opt">
                <input type="radio" name="category" value={c.value} required checked={props.values?.category === c.value} />
                <span>{c.label}</span>
                {c.note !== "" && <span class="note">{c.note}</span>}
              </label>
            ))}
          </fieldset>
          <label class="field-label" for="contact-body">
            内容
          </label>
          <textarea id="contact-body" name="body" required maxlength={INQUIRY_BODY_MAX} placeholder="どの画面で、何をしたら、どうなったかを書いてもらえると助かります。">
            {props.values?.body ?? ""}
          </textarea>
          <p class="hint">パスワードや API キーなどの秘密の情報は書かないでください。</p>
          <div class="actions">
            <button type="submit">送る</button>
          </div>
        </form>
      )}
    </Layout>
  );
}
