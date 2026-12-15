/**
 * 登録時のページ（ADR 0016）。ログインの後、ダッシュボードの前に1回だけ出す。アンケートと利用規約への同意。
 * 質問を、枠で囲まずに見出しと線だけで並べる。選択肢は行全体を押せるようにする（スマホで押しやすく）。
 * 利用規約は、文字を押すとダイアログで開く。スクリプトが動かなければ /terms を開く
 */
import { SURVEY_QUESTIONS, type SurveyAnswers } from "../domain/survey.ts";
import { Layout } from "./layout.tsx";
import { TermsBody, termsCss } from "./terms.tsx";

const css = `
.survey{margin-top:56px}
.survey fieldset{border:0;margin:0 0 56px;padding:0;min-width:0}
.survey legend{font-size:18px;font-weight:700;line-height:1.5;padding:0;margin:0 0 12px}
.survey .opt{display:flex;align-items:center;gap:14px;min-height:56px;padding:0 4px;border-bottom:1px solid var(--line);cursor:pointer}
.survey .opt:first-of-type{border-top:1px solid var(--line)}
.survey .opt:hover{background:var(--hover)}
.survey input[type=radio],.survey input[type=checkbox]{width:20px;height:20px;margin:0;accent-color:var(--action);flex:none}
.survey .opt .note{color:var(--muted);font-size:14px;margin-left:auto}
.survey .opt:has(input:checked){font-weight:700}
.survey .opt:has(input:focus-visible){outline:3px solid var(--action);outline-offset:-3px}
.survey .agree{display:flex;align-items:flex-start;gap:14px;cursor:pointer;padding:4px}
.survey .agree input{margin-top:5px}
.survey .agree:has(input:focus-visible){outline:3px solid var(--action);outline-offset:2px}
.survey .agree a{font-weight:600}
.survey .actions{margin-top:40px}
dialog.terms-dialog{border:0;border-radius:8px;padding:0;width:min(720px,calc(100vw - 32px));max-height:min(80vh,800px);box-shadow:0 8px 32px rgba(0,0,0,.18);color:var(--text);overflow:hidden}
dialog.terms-dialog[open]{display:flex;flex-direction:column}
dialog.terms-dialog::backdrop{background:rgba(22,24,29,.45)}
dialog.terms-dialog .head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:16px;padding:12px 16px 12px 24px;border-bottom:1px solid var(--line)}
dialog.terms-dialog .head h2{margin:0;font-size:20px}
dialog.terms-dialog .head form{margin:0}
/* 閉じるは控えめに（このページの主な操作は「回答してはじめる」） */
dialog.terms-dialog .head button{background:none;color:var(--text);border:1px solid var(--line);padding:8px 16px;min-height:44px;width:auto;font-weight:600}
dialog.terms-dialog .head button:hover{background:var(--hover)}
dialog.terms-dialog .body{flex:1;min-height:0;overflow-y:auto;padding:24px}
@media (max-width:480px){
  .survey fieldset{margin-bottom:48px}
  dialog.terms-dialog{margin:0;inset:0;width:100%;max-width:100%;height:100%;max-height:100%;border-radius:0}
  dialog.terms-dialog .head{padding:8px 8px 8px 16px}
  dialog.terms-dialog .body{padding:20px 16px 32px}
}
${termsCss}
`;

/** 「利用規約」を押したら、ページを移らずにダイアログで開く */
const script = `
document.querySelector('[data-terms-open]')?.addEventListener('click', (e) => {
  const d = document.getElementById('terms-dialog');
  if (d && typeof d.showModal === 'function') { e.preventDefault(); d.showModal(); }
});
`;

export type WelcomeError = "answers" | "terms";

/** アンケートの質問（登録時のページと設定の画面で同じものを出す）。選択肢は行全体を押せる */
export function SurveyFields({ values }: { values?: Partial<Record<string, string>> | undefined }) {
  return (
    <>
      {SURVEY_QUESTIONS.map((q) => (
        <fieldset>
          <legend>{q.label}</legend>
          {q.options.map((o) => (
            <label class="opt">
              <input type="radio" name={q.name} value={o.value} required checked={values?.[q.name] === o.value} />
              <span>{o.label}</span>
              {"note" in o && <span class="note">{o.note}</span>}
            </label>
          ))}
        </fieldset>
      ))}
    </>
  );
}

/** 設定の画面でも、登録時のページと同じ見た目でアンケートを出す */
export const surveyFieldsCss = css
  .split("\n")
  .filter((l) => l.startsWith(".survey ") && !l.includes(".agree") && !l.includes(".actions"))
  .join("\n");

export function SurveyPage(props: {
  csrf: string;
  next: string;
  /** アンケートを出すか（答えた人には出さない） */
  showSurvey: boolean;
  /** 利用規約への同意を求めるか（まだ同意していなければ。最初の1回だけ） */
  needTerms: boolean;
  values?: Partial<Record<string, string>> | undefined;
  error?: WelcomeError;
}) {
  return (
    <Layout title="はじめに" css={css}>
      {props.showSurvey ? (
        <>
          <h1>はじめに、{SURVEY_QUESTIONS.length}つだけ</h1>
          <p class="lead">あなたの経験によって、AIでの開発にかかる時間や費用は変わります。見積もりの精度を上げるために使います。</p>
        </>
      ) : (
        <>
          <h1>利用規約への同意</h1>
          <p class="lead">続けて使うには、利用規約への同意が必要です。</p>
        </>
      )}
      {props.error === "answers" && (
        <p class="error" role="alert">
          すべての質問で選んでください。
        </p>
      )}
      {props.error === "terms" && (
        <p class="error" role="alert">
          利用規約に同意してください。
        </p>
      )}
      <form class="survey" method="post" action="/welcome">
        <input type="hidden" name="csrf" value={props.csrf} />
        <input type="hidden" name="next" value={props.next} />
        {props.showSurvey && <SurveyFields values={props.values} />}
        {props.needTerms && (
          <label class="agree">
            <input type="checkbox" name="terms" value="agree" required aria-invalid={props.error === "terms" ? "true" : undefined} />
            <span>
              <a href="/terms" target="_blank" rel="noopener" data-terms-open aria-haspopup="dialog">
                利用規約
              </a>
              に同意する
            </span>
          </label>
        )}
        <div class="actions">
          {props.showSurvey ? (
            <>
              <button type="submit" name="action" value="answer">
                回答してはじめる
              </button>
            </>
          ) : (
            <button type="submit" name="action" value="terms">
              同意して続ける
            </button>
          )}
        </div>
      </form>
      {props.needTerms && (
        <>
          <dialog id="terms-dialog" class="terms-dialog" aria-labelledby="terms-title">
            <div class="head">
              <h2 id="terms-title">利用規約</h2>
              <form method="dialog">
                <button type="submit">閉じる</button>
              </form>
            </div>
            <div class="body">
              <TermsBody />
            </div>
          </dialog>
          <script dangerouslySetInnerHTML={{ __html: script }} />
        </>
      )}
    </Layout>
  );
}
