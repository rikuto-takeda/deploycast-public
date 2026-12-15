/** 運営者だけが見る画面：DeployCast が払っている AI の利用料（ADR 0011 §5）。上限がドルなので、ドルで出す */
import type { Child } from "hono/jsx";
import type { AuditRow } from "../lib/admin.ts";
import type { AiSpendReport } from "../llm/budget.ts";
import { MIN_SAMPLE, PAPER_MIN_CELL } from "../estimate/gamma.ts";
import { costComparison, ESTIMATE_METHODS, featureStatus, isDone, mre, type ResearchData, type ResearchFeature, spearman, type Spearman } from "../estimate/research-data.ts";
import { complexityClass, COMPLEXITY_THRESHOLDS } from "../estimate/complexity.ts";
import type { PromptRates } from "../estimate/prompt-model.ts";
import type { MoneyFormat } from "./format.ts";
import { duration, jpDate, modelLabel, moneyFormat, percent } from "./format.ts";

export const adminCss = `
.spend-now{margin:0 0 8px;font-size:56px;font-weight:700;line-height:1.1;font-variant-numeric:tabular-nums}
.spend-now small{font-size:20px;font-weight:400;color:var(--muted);margin-left:8px}
.spend-provider{margin:40px 0 0;max-width:720px}
.spend-provider h2{font-size:18px;margin:0 0 4px}
.spend-provider .spend-now{font-size:32px}
.spend-provider .spend-now small{font-size:15px}
.spend-bar{height:8px;background:var(--line);border-radius:4px;overflow:hidden;max-width:560px;margin:16px 0 8px}
.spend-bar span{display:block;height:100%;background:var(--action);border-radius:4px}
.spend-bar.over span{background:var(--text)}
.spend-note{color:var(--muted);font-size:14px;margin:0;max-width:40em}
.admin section{padding:48px 0 0}
.admin h2{font-size:22px;margin:0 0 16px}
.admin table{width:100%;border-collapse:collapse;font-size:15px}
.admin th{text-align:left;font-weight:400;color:var(--muted);font-size:13px;padding:0 16px 8px 0;border-bottom:1px solid var(--line)}
.admin td{padding:12px 16px 12px 0;border-bottom:1px solid var(--line);overflow-wrap:anywhere}
.admin .n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.admin .empty{color:var(--muted);font-size:14px}
.admin-nav{display:flex;gap:24px;flex-wrap:wrap;margin:0 0 40px;border-bottom:1px solid var(--line)}
.admin-nav a{padding:10px 0;color:var(--muted);text-decoration:none;border-bottom:2px solid transparent;margin-bottom:-1px}
.admin-nav a[aria-current="page"]{color:var(--text);font-weight:700;border-bottom-color:var(--text)}
.admin .scroll{overflow-x:auto;-webkit-overflow-scrolling:touch}
.admin{min-width:0;max-width:100%}
.admin .scroll{max-width:100%}
.admin .scroll table.wide-t{min-width:1080px}
.admin .scroll table.mid-t{min-width:720px}
.admin .wide-t td:first-child{min-width:220px}
.admin td.state{white-space:nowrap}
.admin section > .spend-note{margin-bottom:20px}
/* 見出しを押すと、その見出しの説明を開く（説明はふだん畳んでおき、表と数字を先に見せる） */
.admin details.explain{margin:0}
.admin details.explain > summary{list-style:none;cursor:pointer;width:max-content;max-width:100%;color:var(--text);font-size:inherit}
.admin details.explain > summary::-webkit-details-marker{display:none}
.admin details.explain > summary > *{display:inline}
.admin details.explain > summary::after{content:"";display:inline-block;width:7px;height:7px;margin:0 0 .25em .6em;border-right:2px solid var(--muted);border-bottom:2px solid var(--muted);transform:rotate(45deg);vertical-align:middle;transition:transform .15s}
.admin details.explain[open] > summary::after{transform:rotate(-135deg);margin-bottom:-.1em}
.admin details.explain > summary:hover > *{text-decoration:underline;text-decoration-color:var(--line);text-underline-offset:6px}
.admin details.explain > summary:focus-visible{outline:3px solid var(--action);outline-offset:4px;border-radius:4px}
.admin details.explain > .lead,.admin details.explain > .spend-note{margin-top:4px}
.admin h1.title + *,.admin details.explain.page-h{margin-bottom:24px}
.admin details.explain.sec-h{margin-bottom:16px}
.admin details.explain.sec-h h2{margin:0}
.admin .computed{margin:-8px 0 16px}
.admin td small{display:block;color:var(--muted);font-size:12px}
.admin .counts{display:grid;grid-template-columns:repeat(auto-fill,minmax(120px,1fr));gap:24px;margin:0;padding:0;list-style:none}
.admin .counts b{display:block;font-size:28px;font-variant-numeric:tabular-nums}
.admin .counts span{color:var(--muted);font-size:13px}
.admin .downloads{display:flex;gap:24px;flex-wrap:wrap;margin:0 0 8px}
/* 集計の更新は、見るための画面の脇役なので控えめなボタンにする */
.admin .refresh{display:flex;align-items:center;gap:8px 16px;flex-wrap:wrap;margin:16px 0 0}
.admin .refresh p{margin:0;color:var(--muted);font-size:14px}
.admin .refresh button{background:none;color:var(--text);border:1px solid var(--line);padding:8px 16px;min-height:44px;width:auto}
.admin .refresh button:hover{background:var(--hover)}
.admin .refresh .started{color:var(--text);font-weight:600}
.admin h3{font-size:17px;margin:32px 0 12px}
.admin .denied td:nth-child(3){font-weight:700}
.admin tfoot td{font-weight:700;border-bottom:0;border-top:2px solid var(--text)}
.admin tr.partial td{color:var(--muted)}
/* 機能ではない行なので、機能の行と線で分け、文字を控えめにする */
.admin tr.unlisted td{color:var(--muted);border-top:1px solid var(--line)}
.admin tr.unlisted small{display:inline;font-size:13px}
.admin details.proj{border-bottom:1px solid var(--line)}
.admin details.proj:first-of-type{border-top:1px solid var(--line)}
.admin details.proj > summary{list-style:none;cursor:pointer;display:grid;grid-template-columns:20px minmax(0,1fr) auto;gap:4px 16px;align-items:baseline;padding:20px 0;min-height:44px}
.admin details.proj > summary::-webkit-details-marker{display:none}
.admin details.proj > summary::before{content:"";width:8px;height:8px;border-right:2px solid var(--muted);border-bottom:2px solid var(--muted);transform:rotate(-45deg);justify-self:center;align-self:center;transition:transform .15s}
.admin details.proj[open] > summary::before{transform:rotate(45deg)}
.admin details.proj > summary:focus-visible{outline:2px solid var(--action);outline-offset:2px}
.admin .proj-name{font-size:17px;font-weight:700;overflow-wrap:anywhere}
.admin .proj-acem{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.admin .proj-acem b{font-size:17px}
.admin .proj-acem small{display:block;color:var(--muted);font-size:12px}
.admin details.proj > .scroll{padding:0 0 24px}
.admin .proj-name small{display:block;font-size:13px;font-weight:400;color:var(--muted);margin-top:2px}
.admin .proj-body{padding:0 0 32px 36px}
.admin .proj-body h3:first-child{margin-top:0}
/* 画面の中の目次。読みたい表へすぐ移れるように、控えめな文字のリンクだけにする */
.admin .toc{display:flex;gap:8px 24px;flex-wrap:wrap;margin:32px 0 0;padding:16px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line);font-size:14px}
.admin .toc a{color:var(--muted);text-decoration:none}
.admin .toc a:hover{color:var(--text);text-decoration:underline}
.admin section[aria-labelledby]{scroll-margin-top:16px}
/* セクションの結論を、表より先に一文で言う */
.admin .headline{font-size:18px;line-height:1.7;margin:0 0 20px;max-width:40em}
.admin .headline b{font-weight:700}
.admin .after-note{margin-top:12px}
.admin .muted{color:var(--muted)}
.admin td .n-l,.admin td.n-l{font-variant-numeric:tabular-nums}
.admin table.formula td:first-child{width:22%;min-width:180px}
.admin table.methods td:first-child{min-width:190px}
.admin table.formula td:nth-child(2){line-height:1.7}
.admin table.acem-diff td:first-child{width:22%;color:var(--muted)}
.admin table.acem-diff td{vertical-align:top;line-height:1.7}
.admin details.fold{margin:24px 0 0}
.admin details.fold > summary{cursor:pointer;font-size:15px;font-weight:700;min-height:44px;display:flex;align-items:center}
.admin details.fold > summary:focus-visible{outline:2px solid var(--action);outline-offset:2px}
.admin details.fold > .scroll,.admin details.fold > .spend-note{margin-top:8px}
.admin .size-cost{margin:32px 0 0}
.admin .size-cost h3{margin:0 0 4px}
.admin .size-cost > .spend-note{margin-bottom:16px}
.admin .size-cost .sc-plot{margin:0 0 48px;max-width:max(480px,calc((100vh - 400px) * 2.4))}
/* 見出し・説明・凡例と合わせて、スクロールせずに散布図の全体が画面に収まるようにする。
   高さを直接縮めると図が箱からはみ出して下の表に重なるので、横幅の上限を画面の高さから決め（縦横比 720:300）、高さは縦横比に任せる */
.admin .size-cost svg{display:block;width:100%;height:auto}
.admin .size-cost text{font:12px system-ui,sans-serif;fill:var(--muted);font-variant-numeric:tabular-nums}
.admin .size-cost text.band{fill:var(--text);font-weight:700;font-size:13px}
.admin .size-cost .grid{stroke:var(--line);stroke-width:1}
.admin .size-cost .bound{stroke:var(--muted);stroke-width:1;stroke-dasharray:4 4}
.admin .size-cost .pt{fill:var(--action);fill-opacity:.75;stroke:var(--bg);stroke-width:1.5;pointer-events:none}
.admin .size-cost .hit{fill:transparent;cursor:default}
.admin .size-cost g:hover .pt{stroke:var(--text)}
.admin .size-cost .pt.gap{fill:var(--bg);stroke:var(--action)}
.admin .size-cost g:hover .pt.gap{stroke:var(--text)}
.admin .size-cost .legend{display:flex;gap:20px;flex-wrap:wrap;margin:0 0 8px;padding:0;list-style:none;font-size:13px;color:var(--muted)}
.admin .size-cost .legend li{display:flex;align-items:center;gap:8px}
.admin .size-cost .legend svg{width:12px;height:12px}
.admin .size-cost .legend .pt{stroke:var(--action);stroke-width:1.5}
.admin .size-cost .headline{margin:0 0 12px}
.admin .size-cost .headline small{display:block;color:var(--muted);font-size:14px;margin-top:2px}
/* 区分の行の下に、全部記録できている機能だけの行を、控えめな文字で添える */
.admin .size-cost tr.has-sub td{border-bottom:0;padding-bottom:4px}
.admin .size-cost tr.sub td{color:var(--muted);font-size:14px;padding-top:0}
.admin .size-cost tr.sub td:first-child{padding-left:16px}
.admin .size-cost tr.all td{font-weight:700;border-top:2px solid var(--text)}
/* 狭い画面では図全体が縮むので、文字と点を図の単位で大きくして、見た目の大きさを保つ */
@media (max-width:600px){.admin .size-cost .sc-plot text.axis-name{display:none}.admin .size-cost .sc-plot text{font-size:22px}.admin .size-cost .sc-plot text.band{font-size:24px}.admin .size-cost .sc-plot .pt{r:9px;stroke-width:3}.admin .size-cost .sc-plot .pt.gap{r:8px}.admin .size-cost .sc-plot .hit{r:18px}}
@media (max-width:720px){.admin .proj-body{padding-left:0}.admin .headline{font-size:16px}}
@media (max-width:720px){.admin details.proj > summary{grid-template-columns:20px minmax(0,1fr)}.admin .proj-acem{grid-column:2;text-align:left;white-space:normal}}
@media (max-width:720px){.spend-now{font-size:40px}.admin .wide{display:none}}
`;

const PURPOSE: Record<string, string> = {
  wbs: "要件定義書の読み込み（WBS・見積もり）",
  wbs_update: "要件定義書の差分の読み込み",
  fp_measure: "FP の数え直し（IFPUG の手順）",
  link: "作業と機能の対応づけ",
  link_classify: "作業と機能の対応づけ・種類と分野の分類",
  intent: "プロンプトの分類",
};
const num = (n: number) => n.toLocaleString("ja-JP");
/** 秒 → "45秒" / "3分" / "1時間20分"（監督時間は1分未満が多いので秒まで出す） */
const secs = (v: number) => (v < 60 ? `${Math.round(v)}秒` : duration(Math.round(v)));
/** 日本時間の日時："10/8 14:05" */
function jpDateTime(iso: string): string {
  const d = new Date(Date.parse(iso) + 9 * 3600 * 1000);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/** 見出しと、押すと開くその説明（説明はふだん畳んでおく） */
function Explain({ heading, children, kind }: { heading: Child; children: Child; kind: "page" | "section" }) {
  return (
    <details class={`explain ${kind === "page" ? "page-h" : "sec-h"}`}>
      <summary>{heading}</summary>
      {children}
    </details>
  );
}

export type AdminTab = "research" | "prompts" | "ai-usage" | "inquiries" | "access";

/** 運営者の画面の切り替え */
export function AdminNav({ current }: { current: AdminTab }) {
  const items: [AdminTab, string, string][] = [
    ["research", "/admin/research", "研究データ"],
    ["prompts", "/admin/prompts", "プロンプトの推移"],
    ["ai-usage", "/admin/ai-usage", "AIの利用料"],
    ["inquiries", "/admin/inquiries", "問い合わせ"],
    ["access", "/admin/access", "アクセスの記録"],
  ];
  return (
    <nav class="admin-nav" aria-label="運営者の画面">
      {items.map(([k, href, label]) => (
        <a href={href} aria-current={k === current ? "page" : undefined}>
          {label}
        </a>
      ))}
    </nav>
  );
}

export function AiUsagePage({ r }: { r: AiSpendReport }) {
  const { money } = moneyFormat();
  return (
    <div class="page admin">
      <AdminNav current="ai-usage" />
      <Explain kind="page" heading={<h1 class="title">AIの利用料</h1>}>
        <p class="lead">DeployCast が払っている分（OpenAI・TypeSafe）です。ユーザーの Claude Code・Codex・Antigravity の料金は含みません。この画面は運営者だけに見えています。</p>
      </Explain>

      <p class="spend-now">
        {money(r.totalMicro)}
        <small>今月の合計（{r.month}）。今月 {num(r.calls)} 回呼び出しました。</small>
      </p>
      {/* 上限は AI の種類ごとに別の枠（OpenAI が使い切っても、安い Jev の対応づけ・分類は止めない） */}
      {r.providers.map((p) => {
        const ratio = p.capTotalMicro === null ? null : p.totalMicro / p.capTotalMicro;
        const label = p.provider === "openai" ? "OpenAI（要件定義書の読み込み）" : "Jev（対応づけ・プロンプトの分類）";
        const env = p.provider === "openai" ? "AI_MONTHLY_CAP_USD_TOTAL・AI_MONTHLY_CAP_USD_PER_REPO" : "JEV_MONTHLY_CAP_USD_TOTAL・JEV_MONTHLY_CAP_USD_PER_REPO";
        return (
          <div class="spend-provider">
            <h2>{label}</h2>
            <p class="spend-now">
              {money(p.totalMicro)}
              <small>{p.capTotalMicro === null ? "（上限なし）" : `／ ${money(p.capTotalMicro)}`}・{num(p.calls)} 回</small>
            </p>
            {ratio !== null && (
              <div class={ratio >= 1 ? "spend-bar over" : "spend-bar"} role="img" aria-label={`上限の${Math.round(ratio * 100)}%`}>
                <span style={`width:${Math.min(100, ratio * 100).toFixed(1)}%`} />
              </div>
            )}
            <p class="spend-note">
              {ratio !== null && ratio >= 1 && "今月の上限に達したため止めています。来月の初め（UTC）に再開します。"}
              {p.capPerRepoMicro !== null &&
                `1つのリポジトリの上限は月 ${money(p.capPerRepoMicro)} です（今月いちばん使ったリポジトリは ${money(p.maxRepoMicro)}）。`}
              上限は wrangler.jsonc の {env} で変えられます。
            </p>
          </div>
        );
      })}

      <section aria-labelledby="purpose-h">
        <h2 id="purpose-h">何に使ったか（今月）</h2>
        {r.byPurpose.length === 0 ? (
          <p class="empty">今月はまだ使っていません。</p>
        ) : (
          <div class="scroll">
          <table>
            <thead>
              <tr>
                <th>用途</th>
                <th>モデル</th>
                <th class="n">回数</th>
                <th class="n wide">入力</th>
                <th class="n wide">うちキャッシュ</th>
                <th class="n wide">出力</th>
                <th class="n">金額</th>
              </tr>
            </thead>
            <tbody>
              {r.byPurpose.map((p) => (
                <tr>
                  <td>{PURPOSE[p.purpose] ?? p.purpose}</td>
                  <td>{p.modelId}</td>
                  <td class="n">{num(p.calls)}</td>
                  <td class="n wide">{num(p.inputTokens)}</td>
                  <td class="n wide">{num(p.cacheReadTokens)}</td>
                  <td class="n wide">{num(p.outputTokens)}</td>
                  <td class="n">{money(p.costMicro)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </section>

      <section aria-labelledby="repo-h">
        <h2 id="repo-h">リポジトリごと（今月）</h2>
        {r.byRepo.length === 0 ? (
          <p class="empty">今月はまだ使っていません。</p>
        ) : (
          <div class="scroll">
          <table>
            <thead>
              <tr>
                <th>リポジトリ</th>
                <th class="n">回数</th>
                <th class="n">金額</th>
              </tr>
            </thead>
            <tbody>
              {r.byRepo.map((p) => (
                <tr>
                  <td>{p.fullName}</td>
                  <td class="n">{num(p.calls)}</td>
                  <td class="n">
                    {money(p.costMicro)}
                    {r.capPerRepoMicro !== null && p.costMicro >= r.capPerRepoMicro && "（上限に達しました）"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </section>

      <section aria-labelledby="month-h">
        <h2 id="month-h">月ごと（直近6か月）</h2>
        {r.months.length === 0 ? (
          <p class="empty">まだ記録がありません。</p>
        ) : (
          <div class="scroll">
          <table>
            <thead>
              <tr>
                <th>月</th>
                <th class="n">回数</th>
                <th class="n">金額</th>
              </tr>
            </thead>
            <tbody>
              {r.months.map((m) => (
                <tr>
                  <td>{m.month}</td>
                  <td class="n">{num(m.calls)}</td>
                  <td class="n">{money(m.costMicro)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </section>
    </div>
  );
}

const METHOD_LABEL: Record<string, string> = {
  bottomup: "ボトムアップ",
  fp_simple: "FP（単純）",
  fp_acem: "ACEM 独自（FP）",
  fp_acem_paper: "ACEM 論文どおり（FP）",
  sp: "SP（単純）",
  sp_acem_paper: "ACEM 論文どおり（SP）",
  prompt: "プロンプト回数",
};
/** データの集まり具合。検証に効く順にまとめる */
const COUNT_GROUPS: [string, [string, string][]][] = [
  [
    "検証に使えるもの",
    [
      ["featuresFinalized", "確定した機能"],
      ["estimatesBeforeStart", "着手前の見積もり"],
      ["featuresCompleted", "完了した機能"],
      ["featuresWithActivity", "作業が記録された機能"],
      ["features", "機能（WBS）"],
    ],
  ],
  [
    "集めた記録",
    [
      ["sessions", "セッション"],
      ["sessionTurns", "ターン"],
      ["turnsFromTranscript", "うち会話の記録から数えたターン（ツールの回数などはなし）"],
      ["sessionsUnobserved", "記録ツールが見ていない間の利用を含むセッション（つなぐ前に始めた会話など）"],
      ["sessionsUsageNoPrompts", "使用量があるのにプロンプトがないセッション（古い CLI。日時とプロンプトが欠けている）"],
      ["pullRequests", "PR"],
      ["commitLinks", "コミットと機能の対応"],
      ["taskLinks", "Issue・PR と機能の対応"],
      ["users", "ユーザー"],
      ["projects", "リポジトリ"],
    ],
  ],
  [
    "要件定義書と規模",
    [
      ["wbsVersionsOk", "WBS の作成（成功）"],
      ["wbsVersionsFailed", "WBS の作成（失敗）"],
      ["forecasts", "予測の記録（日ごと）"],
      ["projectsCompleted", "全機能が完了したプロジェクト（確定前）"],
      ["projectsMeasured", "最終の規模を測り終えたプロジェクト"],
      ["projectsMeasureFailed", "最終の規模を測れなかったプロジェクト"],
    ],
  ],
];
/** 1 FP あたりの行数 */
const lpf = (v: number | null) => (v === null ? "—" : `${v} 行`);
const ratioText = (v: number | null) => (v === null ? "—" : percent(v));

/** 実際 − 見積もり。"+$1.20" / "−$0.40" */
function diff(money: MoneyFormat["money"], micro: number): string {
  if (micro === 0) return "±$0.00";
  return micro > 0 ? `+${money(micro)}` : `−${money(-micro)}`;
}
const times = (r: number | null) => (r === null ? "—" : `${r.toFixed(2)}倍`);
/** 大きなトークン数を読みやすく："5.33億" / "1,234万" / "8,000" */
function bigTok(n: number): string {
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(2)}億`;
  if (n >= 10_000) return `${num(Math.round(n / 10_000))}万`;
  return num(Math.round(n));
}

type Gamma = Record<string, unknown>;
type Kind = "simple" | "acem" | "paper";
type Unit = "fp" | "sp";
const percentText = (x: number) => `${(x * 100).toFixed(1)}%`;

/** 見積もりの方法ごとの式（画面に出す説明）と、γ の種類 */
const METHOD_INFO: Record<string, { formula: string; kind?: Kind; unit?: Unit }> = {
  bottomup: { formula: "要件定義書を読んだ AI が答えたトークン数 × 単価" },
  fp_simple: { formula: "FP × γ（全トークン ÷ FP の中央値）× 単価", kind: "simple", unit: "fp" },
  fp_acem: { formula: "FP × γ（1回目の作業のトークン ÷ FP の中央値）× RF（実測：全体 ÷ 1回目）× 単価", kind: "acem", unit: "fp" },
  fp_acem_paper: { formula: "FP × γ（元のトークンの合計 ÷ FP の合計）× RF（1 ＋ r × n）× CF（1 ＋ α × 位置）× 単価", kind: "paper", unit: "fp" },
  sp: { formula: "SP × γ（全トークン ÷ SP の中央値）× 単価", kind: "simple", unit: "sp" },
  sp_acem_paper: { formula: "SP × γ_SP（中くらいの機能の合計 ÷ SP の合計）× CW（複雑度の重み）× RF × CF × 単価", kind: "paper", unit: "sp" },
  prompt: { formula: "複雑度ごとの指示の回数 × 1回あたりの実績の AI コスト（画面の「あといくら」と同じ）" },
};

function gammaOf(gs: Gamma[], kind: string, unit: string, key: string): Gamma | undefined {
  return gs.find((g) => g["kind"] === kind && g["unit"] === unit && g["group_key"] === key);
}
const gNum = (g: Gamma | undefined, k: string): number | null => (g === undefined || g[k] == null ? null : Number(g[k]));

/** そのリポジトリ（省略するとどれか）の、最新の予測の記録に残した「プロンプト回数」の係数（ADR 0025） */
function latestPromptRates(d: ResearchData, project?: string): PromptRates | null {
  const rows = d.forecasts
    .filter((r) => r["prompt_rates"] != null && (project === undefined || r["project"] === project))
    .sort((a, b) => String(b["as_of"]).localeCompare(String(a["as_of"])));
  try {
    return rows[0] === undefined ? null : (JSON.parse(String(rows[0]["prompt_rates"])) as PromptRates);
  } catch {
    return null;
  }
}

/** 区分ごとの X回："A 3回（仮）・B 6.2回（12件の平均）" */
function promptCounts(r: PromptRates): string {
  return (["A", "B", "C"] as const)
    .map((c) => {
      const p = r.prompts[c];
      return `${c} ${Number(p.value.toFixed(1))}回（${p.source === "actual" ? `${num(p.n)}件の平均` : "仮の値"}）`;
    })
    .join("・");
}

/** 件数は足りているが、係数をまだ計算していない（集計の数分後に計算する） */
const PENDING = "計算待ち（件数は足りています。集計のあと数分で出ます。毎日の集計なら 10:30 ごろ）";

/** 見積もりに使う γ の行：独自の方法はモデルの値（なければ全体）、論文どおりは全体 */
function usedGamma(d: ResearchData, kind: Kind, unit: Unit, model: string | null): Gamma | undefined {
  return (kind !== "paper" && model !== null ? gammaOf(d.gammas, kind, unit, `model:${model}`) : undefined) ?? gammaOf(d.gammas, kind, unit, "all");
}

/** progress：まだ γ が出ていないとき、計算に使える機能の数（全体の行だけ） */
function GammaCell({ g, progress, blocked }: { g: Gamma | undefined; progress?: number | undefined; blocked?: string | undefined }) {
  if (g === undefined && blocked !== undefined)
    return (
      <td class="n">
        まだ出せません<small>{blocked}</small>
      </td>
    );
  if (g === undefined && progress !== undefined && progress >= MIN_SAMPLE)
    return (
      <td class="n">
        計算待ち<small>使える機能 {num(progress)}件</small>
      </td>
    );
  if (g === undefined && progress !== undefined && progress < MIN_SAMPLE)
    return (
      <td class="n">
        あと {num(MIN_SAMPLE - progress)}件<small>使える機能 {num(progress)}／{num(MIN_SAMPLE)}件</small>
      </td>
    );
  if (g === undefined) return <td class="n">—</td>;
  return (
    <td class="n">
      {num(Math.round(Number(g["gamma_in"])))} ／ {num(Math.round(Number(g["gamma_out"])))}
      <small>
        {num(Number(g["sample_size"]))}件{g["rf"] === null ? "" : `・RF ${Number(g["rf"]).toFixed(2)}`}
        {g["cf"] == null ? "" : `・CF ${Number(g["cf"]).toFixed(2)}`}
      </small>
    </td>
  );
}

const GAMMA_COLS: { kind: Kind; unit: Unit; label: string }[] = [
  { kind: "simple", unit: "fp", label: "FP・単純" },
  { kind: "acem", unit: "fp", label: "FP・ACEM（独自）" },
  { kind: "paper", unit: "fp", label: "FP・ACEM（論文）" },
  { kind: "simple", unit: "sp", label: "SP・単純" },
  { kind: "acem", unit: "sp", label: "SP・ACEM（独自）" },
  { kind: "paper", unit: "sp", label: "SP・ACEM（論文）" },
];

/** 畳んで出すグループ別の γ */
const GROUPS: [string, string][] = [
  ["モデル別の γ", "model:"],
  ["複雑度区分別の γ（A：FP 20未満、B：20〜40未満、C：40以上）", "class:"],
  ["分野別の γ", "domain:"],
];

/** 1. どの見積もりが当たっているか（すべてのリポジトリ） */
function AccuracySection({ d }: { d: ResearchData }) {
  const { money } = moneyFormat();
  const cost = costComparison(d.features);
  const rows = ESTIMATE_METHODS.map((m) => ({
    m,
    s: d.scores.find((x) => x.method === m),
    c: cost.find((x) => x.method === m),
    estimated: d.features.filter((f) => f.latestBeforeStart[m] !== undefined).length,
  }));
  const ranked = rows.filter((r) => r.s?.mdmre != null && r.s.n >= 5).sort((a, b) => (a.s?.mdmre ?? 0) - (b.s?.mdmre ?? 0));
  const best = ranked[0];
  return (
    <section aria-labelledby="acc-h">
      <Explain kind="section" heading={<h2 id="acc-h">どの見積もりが当たっているか</h2>}>
        <p class="spend-note">
          着手前に出した最後の見積もりと、完成した機能の実績を、すべてのリポジトリで比べています。外れの割合は |実績 − 見積もり| ÷ 実績（トークン）、金額は完了・確定した機能の合計です。
        </p>
      </Explain>
      <p class="headline">
        {best === undefined ? (
          "まだ比べられる機能が少なく（5件未満）、どの方法が当たるかは言えません。"
        ) : (
          <>
            いま一番当たっているのは<b>{METHOD_LABEL[best.m]}</b>です。外れの中央値は {ratioText(best.s?.mdmre ?? null)}（確定した {num(best.s?.n ?? 0)}件）。
          </>
        )}
      </p>
      <div class="scroll">
        <table class="mid-t methods">
          <thead>
            <tr>
              <th>方法</th>
              <th class="n">比べた機能</th>
              <th class="n">外れの中央値</th>
              <th class="n">25%以内に収まった割合</th>
              <th class="n">見積もり（完了分）</th>
              <th class="n">実際（完了分）</th>
              <th class="n">実際÷見積もり</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr class={r.s === undefined && r.c === undefined ? "partial" : undefined}>
                <td>
                  {METHOD_LABEL[r.m]}
                  {r.s === undefined && r.c === undefined && <small>着手前の見積もり {num(r.estimated)}件。完成した機能はまだありません</small>}
                </td>
                <td class="n">{r.s === undefined ? "—" : num(r.s.n)}</td>
                <td class="n">
                  {ratioText(r.s?.mdmre ?? null)}
                  {r.s?.mmre != null && <small>平均 {ratioText(r.s.mmre)}</small>}
                </td>
                <td class="n">{ratioText(r.s?.pred25 ?? null)}</td>
                <td class="n">{r.c === undefined ? "—" : money(r.c.estimatedMicro)}</td>
                <td class="n">
                  {r.c === undefined ? "—" : money(r.c.actualMicro)}
                  {r.c !== undefined && <small>{num(r.c.n)}件</small>}
                </td>
                <td class="n">{times(r.c?.ratio ?? null)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p class="spend-note after-note">
        外れの中央値（MdMRE）・平均（MMRE）は小さいほど、25%以内に収まった割合（PRED(25)）は大きいほど良い値です。実際÷見積もりが1より大きければ、見積もりが少なすぎます。
      </p>
    </section>
  );
}

/** 2. 計算式と、いまの係数。独自の ACEM と論文どおりの ACEM の違い */
function FormulaSection({ d }: { d: ResearchData }) {
  const all = (kind: Kind, unit: Unit) => gammaOf(d.gammas, kind, unit, "all");
  const progress = (kind: Kind, unit: Unit) => d.gammaProgress.find((p) => p.kind === kind && p.unit === unit)?.n ?? 0;
  const own = all("acem", "fp");
  const paper = all("paper", "fp");
  const computedAt = d.gammas.map((g) => String(g["computed_at"])).sort().at(-1);
  const rates = latestPromptRates(d);
  const coef = (g: Gamma | undefined, kind: Kind, unit: Unit) =>
    g === undefined && kind === "paper" && unit === "sp" && progress(kind, unit) >= MIN_SAMPLE && d.paperSpMedium < PAPER_MIN_CELL ? (
      <span class="muted">
        まだ出せません（中くらいの複雑度（B：FP 20〜40未満）の機能があと {num(PAPER_MIN_CELL - d.paperSpMedium)}件。今 {num(d.paperSpMedium)}／{num(PAPER_MIN_CELL)}件。論文の SP は B の機能だけで γ を出すため）
      </span>
    ) : g === undefined && progress(kind, unit) >= MIN_SAMPLE ? (
      <span class="muted">{PENDING}</span>
    ) : g === undefined ? (
      <span class="muted">
        まだ出せません（あと {num(Math.max(0, MIN_SAMPLE - progress(kind, unit)))}件。使える機能 {num(progress(kind, unit))}／{num(MIN_SAMPLE)}件）
      </span>
    ) : (
      <>
        γ ＝ 入力 {num(Math.round(Number(g["gamma_in"])))}・出力 {num(Math.round(Number(g["gamma_out"])))}（1 {unit === "fp" ? "FP" : "SP"} あたり）
        {g["rf"] != null && <>・RF {Number(g["rf"]).toFixed(2)}</>}
        {g["cf"] != null && <>・CF {Number(g["cf"]).toFixed(2)}</>}
        <small>
          {num(Number(g["sample_size"]))}件から計算
          {g["alpha"] != null && `。r ${percentText(Number(g["rej_rate"]))}・n ${Number(g["retries"]).toFixed(2)}・α ${Number(g["alpha"]).toFixed(2)}`}
        </small>
      </>
    );
  return (
    <section aria-labelledby="gamma-h">
      <Explain kind="section" heading={<h2 id="gamma-h">計算式と、いまの係数</h2>}>
        <p class="spend-note">
          係数は、確定した機能の実績から毎日計算し直します。見積もりには、その機能に着手する前の係数を使います。独自の方法は、そのプロジェクトで一番使っているモデルの値（なければ全体の値）を使い、論文どおりの方法は全体の値を使います。
        </p>
      </Explain>
      {computedAt !== undefined && <p class="spend-note computed">最後に計算した日：{jpDate(computedAt)}</p>}
      <div class="scroll">
        <table class="mid-t formula">
          <thead>
            <tr>
              <th>方法</th>
              <th>式</th>
              <th>いまの係数（すべてのモデル）</th>
            </tr>
          </thead>
          <tbody>
            {ESTIMATE_METHODS.map((m) => {
              const info = METHOD_INFO[m];
              return (
                <tr>
                  <td>{METHOD_LABEL[m]}</td>
                  <td>{info?.formula}</td>
                  <td>
                    {info?.kind !== undefined && info.unit !== undefined ? (
                      coef(all(info.kind, info.unit), info.kind, info.unit)
                    ) : m === "prompt" ? (
                      rates === null ? (
                        <span class="muted">まだ記録がありません</span>
                      ) : (
                        <>
                          X回 ＝ {promptCounts(rates)}
                          <small>1回あたりの AI コストはリポジトリごと（そのリポジトリで指示が20回以上あればその実績、なければ全体の実績）</small>
                        </>
                      )
                    ) : (
                      <span class="muted">係数なし（AI が直接答えた値）</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <h3>独自の ACEM と、論文どおりの ACEM の違い</h3>
      <div class="scroll">
        <table class="mid-t acem-diff">
          <thead>
            <tr>
              <th />
              <th>独自（実測で補正）</th>
              <th>論文どおり（El-Ramly 2026）</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>元のトークン</td>
              <td>却下のなかったターンのトークン全部（前の作業から持ち越した文脈も含む）</td>
              <td>却下のなかったターンの入力から、前の作業から持ち越した文脈を除いたもの（§3.2.2）</td>
            </tr>
            <tr>
              <td>γ の出し方</td>
              <td>機能ごとの「元のトークン ÷ FP」の中央値</td>
              <td>元のトークンの合計 ÷ FP の合計（§3.6 Step 4）</td>
            </tr>
            <tr>
              <td>γ（1 FP あたり 入力 ／ 出力）</td>
              <td class="n-l">{own === undefined ? "—" : `${num(Math.round(Number(own["gamma_in"])))} ／ ${num(Math.round(Number(own["gamma_out"])))}`}</td>
              <td class="n-l">{paper === undefined ? "—" : `${num(Math.round(Number(paper["gamma_in"])))} ／ ${num(Math.round(Number(paper["gamma_out"])))}`}</td>
            </tr>
            <tr>
              <td>RF（やり直しの倍率）</td>
              <td>
                {gNum(own, "rf")?.toFixed(2) ?? "—"}
                <small>全体のトークン ÷ 1回目の作業のトークン の中央値</small>
              </td>
              <td>
                {gNum(paper, "rf")?.toFixed(2) ?? "—"}
                <small>
                  1 ＋ r × n（式6）
                  {paper !== undefined && gNum(paper, "rej_rate") !== null && `＝ 1 ＋ ${percentText(gNum(paper, "rej_rate") ?? 0)} × ${(gNum(paper, "retries") ?? 0).toFixed(2)}`}。r は人の却下の割合、n は却下1回あたりの再試行
                </small>
              </td>
            </tr>
            <tr>
              <td>CF（文脈の膨らみ）</td>
              <td>
                掛けない（1）<small>γ の中に含まれる</small>
              </td>
              <td>
                {gNum(paper, "cf")?.toFixed(2) ?? "—"}
                <small>1 ＋ α × 位置（式7）{paper !== undefined && gNum(paper, "alpha") !== null && `。α ＝ ${(gNum(paper, "alpha") ?? 0).toFixed(2)}`}</small>
              </td>
            </tr>
            <tr>
              <td>見積もり（1 FP あたり）</td>
              <td class="n-l">{own === undefined ? "—" : `${bigTok((Number(own["gamma_in"]) + Number(own["gamma_out"])) * (gNum(own, "rf") ?? 1))} トークン`}</td>
              <td class="n-l">{paper === undefined ? "—" : `${bigTok((Number(paper["gamma_in"]) + Number(paper["gamma_out"])) * (gNum(paper, "rf") ?? 1) * (gNum(paper, "cf") ?? 1))} トークン`}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="spend-note after-note">単価はどちらも同じで、そのプロジェクトの実績のキャッシュの割合で分けた入力の単価と、出力の単価を使います（論文の P も「キャッシュなどの割引のあと」）。</p>

      {GROUPS.map(([title, prefix]) => {
        const keys = [...new Set(d.gammas.map((g) => String(g["group_key"])).filter((k) => k.startsWith(prefix)))].sort();
        if (keys.length === 0) return prefix === "class:" ? <SizeCostChart d={d} /> : null;
        return (
          <>
          <details class="proj">
            <summary>
              <span class="proj-name">{title}</span>
              <span class="proj-acem" />
            </summary>
            <div class="scroll">
              <table class="mid-t">
                <thead>
                  <tr>
                    <th>{prefix === "model:" ? "モデル" : prefix === "class:" ? "区分" : "分野"}</th>
                    {GAMMA_COLS.map((c) => (
                      <th class="n">{c.label}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>すべて</td>
                    {GAMMA_COLS.map((c) => (
                      <GammaCell
                        g={gammaOf(d.gammas, c.kind, c.unit, "all")}
                        progress={progress(c.kind, c.unit)}
                        blocked={c.kind === "paper" && c.unit === "sp" && progress(c.kind, c.unit) >= MIN_SAMPLE && d.paperSpMedium < PAPER_MIN_CELL ? `中くらいの機能 ${num(d.paperSpMedium)}／${num(PAPER_MIN_CELL)}件` : undefined}
                      />
                    ))}
                  </tr>
                  {keys.map((key) => (
                    <tr>
                      <td>{prefix === "model:" ? modelLabel(key.slice(prefix.length)) : key.slice(prefix.length)}</td>
                      {GAMMA_COLS.map((c) => (
                        <GammaCell g={gammaOf(d.gammas, c.kind, c.unit, key)} />
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
          {prefix === "class:" && <SizeCostChart d={d} />}
          </>
        );
      })}
    </section>
  );
}

/** 規模と AI 使用料の散布図に使う機能：完了・確定し、FP と実績の金額がある（外したもの・消したものは除く）。使用料の安い順 */
export function sizeCostPoints(features: ResearchFeature[]) {
  return features
    .filter((f) => f.removedAt === null && f.researchExcludedAt === null && f.fp !== null && f.fp > 0 && (f.actual?.costMicro ?? 0) > 0 && isDone(f))
    .map((f) => ({ f, fp: f.fp ?? 0, cost: f.actual?.costMicro ?? 0, cls: complexityClass(f.fp), gap: f.coverage?.commitsUnrecorded ?? 0 }))
    .sort((a, b) => a.cost - b.cost || a.fp - b.fp);
}

/** 対数目盛の目盛り（1・2・5 × 10^n。ドル） */
function logTicks(lo: number, hi: number): number[] {
  const out: number[] = [];
  // 桁が多いと目盛りの文字が重なるので、2桁までは 1・2・5、4桁までは 1・3、それより多いと 1 だけにする
  const decades = Math.round(Math.log10(hi / lo));
  const steps = decades <= 2 ? [1, 2, 5] : decades <= 4 ? [1, 3] : [1];
  for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++)
    for (const k of steps) {
      const v = k * 10 ** e;
      if (v >= lo * 0.999 && v <= hi * 1.001) out.push(v);
    }
  return out;
}
const dollarTick = (v: number) => (v >= 1 ? `$${num(v)}` : `$${Number(v.toPrecision(2))}`);

/** 規模が小さすぎないかを確かめる機能の上限（FP がこれ未満） */
const SMALL_FP = 10;

const rhoNum = (v: number) => v.toFixed(2);
/** "ρ = 0.42（54件）" */
const rhoText = (r: Spearman) => `ρ = ${rhoNum(r.rho)}（${num(r.n)}件）`;
/** "95%信頼区間 0.17〜0.62" */
const ciText = (r: Spearman) => (r.ci === null ? "" : `95%信頼区間 ${rhoNum(r.ci[0])}〜${rhoNum(r.ci[1])}`);

function median(v: number[]): number {
  const s = [...v].sort((a, b) => a - b);
  const h = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? (s[h] ?? 0) : ((s[h - 1] ?? 0) + (s[h] ?? 0)) / 2;
}

/**
 * 規模（FP）× AI 使用料の散布図。ABC の3段階の平均では見えない、区分の中の散らばりを見るためのもの。
 * 1つの点が1つの機能（横：使用料、縦：FP）。使用料は桁がばらつくので横軸は対数目盛。
 * A／B／C の境目（FP 20・40）に点線を引く。点にカーソルを当てると、機能の名前・FP・使用料が出る（title）。
 * DeployCast で記録していない人のコミットがある機能（使用料が実際より少なく出る）は、白抜きの点で区別する。
 * 色だけに頼らないよう、形（塗り／白抜き）と凡例・表の列でも示す
 */
function SizeCostChart({ d }: { d: ResearchData }) {
  const { money } = moneyFormat();
  const pts = sizeCostPoints(d.features);
  const head = (
    <>
      <h3 id="size-cost-h">規模と AI 使用料</h3>
      <p class="spend-note">
        完了・確定した機能を1つずつ点で打っています。横は実際の AI 使用料（対数目盛）、縦は規模（FP）。点線は A／B／C の境目です。白抜きの点は、DeployCast で記録していない人のコミットがある機能で、使用料が実際より少なく出ています。点にカーソルを当てると機能の名前が出ます。
      </p>
    </>
  );
  if (pts.length < 2)
    return (
      <div class="size-cost" role="group" aria-labelledby="size-cost-h">
        {head}
        <p class="empty">まだ描けません（完了した機能で FP と使用料があるもの {num(pts.length)}件。2件から描きます）。</p>
      </div>
    );

  const W = 720;
  const H = 300;
  const m = { l: 48, r: 40, t: 44, b: 40 };
  const iw = W - m.l - m.r;
  const ih = H - m.t - m.b;
  const usd = (micro: number) => micro / 1_000_000;
  const lo = 10 ** Math.floor(Math.log10(usd(pts[0]?.cost ?? 1)));
  const hi = Math.max(10 ** Math.ceil(Math.log10(usd(pts.at(-1)?.cost ?? 1))), lo * 10);
  const span = Math.log10(hi) - Math.log10(lo);
  const x = (v: number) => m.l + ((Math.log10(v) - Math.log10(lo)) / span) * iw;
  const maxFp = Math.max(...pts.map((p) => p.fp), COMPLEXITY_THRESHOLDS.C + 10);
  const step = maxFp > 100 ? 50 : maxFp > 50 ? 20 : 10;
  const top = Math.ceil(maxFp / step) * step;
  const y = (fp: number) => m.t + ih - (fp / top) * ih;
  const yTicks = Array.from({ length: top / step + 1 }, (_, i) => i * step);
  const bands: [string, number, number][] = [
    ["A", 0, COMPLEXITY_THRESHOLDS.B],
    ["B", COMPLEXITY_THRESHOLDS.B, COMPLEXITY_THRESHOLDS.C],
    ["C", COMPLEXITY_THRESHOLDS.C, top],
  ];
  // FP の上限が大きいと A・B の帯が細くなり、ラベルが重なるので、下から順に 16 ずつ離して置く
  const bandLabelYs: [string, number][] = [];
  for (const [c, lo2, hi2] of bands) {
    const center = (y(lo2) + y(hi2)) / 2 + 4;
    const prev = bandLabelYs.at(-1)?.[1];
    bandLabelYs.push([c, prev === undefined ? center : Math.min(center, prev - 16)]);
  }
  const summary = (ps: typeof pts) => {
    const cs = ps.map((p) => p.cost);
    const gaps = ps.filter((p) => p.gap > 0).length;
    if (cs.length === 0) return { n: 0, gaps, min: null, med: null, mean: null, max: null };
    return { n: cs.length, gaps, min: Math.min(...cs), med: median(cs), mean: cs.reduce((a, b) => a + b, 0) / cs.length, max: Math.max(...cs) };
  };
  // 区分ごと（と全体）に、全部の機能と、全部記録できている機能だけ（白抜きを除く）を並べ、抜けの影響を見せる
  const groups: { label: string; ps: typeof pts; all?: boolean }[] = [
    ...(["A", "B", "C"] as const).map((c) => ({ label: c, ps: pts.filter((p) => p.cls === c) })),
    { label: "すべて", ps: pts, all: true },
  ];
  const stats = groups.map((g) => ({ ...g, s: summary(g.ps), clean: summary(g.ps.filter((p) => p.gap === 0)) }));
  // 規模と使用料の順位相関。対数目盛のデータで外れ値に強いので、ピアソンではなくスピアマンにする
  const rho = spearman(pts.map((p) => p.fp), pts.map((p) => p.cost));
  const cleanPts = pts.filter((p) => p.gap === 0);
  const rhoClean = cleanPts.length === pts.length ? null : spearman(cleanPts.map((p) => p.fp), cleanPts.map((p) => p.cost));
  const small = pts.filter((p) => p.fp < SMALL_FP).sort((a, b) => a.fp - b.fp);
  const name = (f: ResearchFeature) => f.name ?? `機能 ${f.ordinal}`;
  const gapText = (p: (typeof pts)[number]) => (p.gap > 0 ? `記録していないコミット ${num(p.gap)}／${num(p.f.coverage?.commits ?? 0)}件` : "");
  const anyGap = pts.some((p) => p.gap > 0);

  return (
    <div class="size-cost" role="group" aria-labelledby="size-cost-h">
      {head}
      <p class="headline">
        規模と使用料の相関：{rho === null ? "まだ出せません（3件から）" : <b>{rhoText(rho)}</b>}
        {rho !== null && (
          <small>
            スピアマンの順位相関{rho.ci === null ? "" : `。${ciText(rho)}`}
            {rhoClean != null && `。全部記録できている機能だけでは ${rhoText(rhoClean)}${rhoClean.ci === null ? "" : `、${ciText(rhoClean)}`}`}
          </small>
        )}
      </p>
      {anyGap && (
        <ul class="legend">
          <li>
            <svg viewBox="0 0 12 12" aria-hidden="true">
              <circle class="pt" cx="6" cy="6" r="4" />
            </svg>
            すべて記録できている
          </li>
          <li>
            <svg viewBox="0 0 12 12" aria-hidden="true">
              <circle class="pt gap" cx="6" cy="6" r="4" />
            </svg>
            記録の抜けあり（使用料が少なく出る）
          </li>
        </ul>
      )}
      <div class="sc-plot">
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMinYMin meet" role="img" aria-label={`規模と AI 使用料の散布図。完了した機能 ${pts.length}件。値は下の表にあります`}>
            {yTicks.map((v) => (
              <>
                <line class="grid" x1={m.l} x2={W - m.r} y1={y(v)} y2={y(v)} />
                <text x={m.l - 8} y={y(v) + 4} text-anchor="end">
                  {v}
                </text>
              </>
            ))}
            {logTicks(lo, hi).map((v) => (
              <text x={x(v)} y={H - m.b + 24} text-anchor="middle">
                {dollarTick(v)}
              </text>
            ))}
            <text class="axis-name" x={m.l - 8} y={m.t - 8} text-anchor="end">
              FP
            </text>
            <text class="axis-name" x={W - m.r} y={H - 2} text-anchor="end">
              AI 使用料 →
            </text>
            {[COMPLEXITY_THRESHOLDS.B, COMPLEXITY_THRESHOLDS.C].map((v) => (
              <line class="bound" x1={m.l} x2={W - m.r} y1={y(v)} y2={y(v)} />
            ))}
            {bandLabelYs.map(([c, ly]) => (
              <text class="band" x={W - m.r + 12} y={ly}>
                {c}
              </text>
            ))}
            {pts.map((p) => (
              <g>
                <circle class="hit" cx={x(usd(p.cost))} cy={y(p.fp)} r={10}>
                  <title>{`${name(p.f)}（${p.f.project}）\nFP ${p.fp}（${p.cls ?? "—"}）・${money(p.cost)}${p.gap > 0 ? `\n${gapText(p)}` : ""}`}</title>
                </circle>
                <circle class={p.gap > 0 ? "pt gap" : "pt"} cx={x(usd(p.cost))} cy={y(p.fp)} r={p.gap > 0 ? 4 : 5} />
              </g>
            ))}
          </svg>
      </div>
      <div class="scroll">
        <table class="mid-t">
          <thead>
            <tr>
              <th>区分</th>
              <th class="n">機能</th>
              <th class="n">いちばん安い</th>
              <th class="n">中央値</th>
              <th class="n">平均</th>
              <th class="n">いちばん高い</th>
              <th class="n">記録の抜けあり</th>
            </tr>
          </thead>
          <tbody>
            {stats.map((r) => {
              const cells = (s: typeof r.s) => (
                <>
                  <td class="n">{num(s.n)}件</td>
                  <td class="n">{s.min === null ? "—" : money(s.min)}</td>
                  <td class="n">{s.med === null ? "—" : money(s.med)}</td>
                  <td class="n">{s.mean === null ? "—" : money(s.mean)}</td>
                  <td class="n">{s.max === null ? "—" : money(s.max)}</td>
                </>
              );
              const sub = r.s.gaps > 0;
              return (
                <>
                  <tr class={[r.all === true ? "all" : "", sub ? "has-sub" : ""].join(" ").trim() || undefined}>
                    <td>{r.label}</td>
                    {cells(r.s)}
                    <td class="n">{num(r.s.gaps)}件</td>
                  </tr>
                  {sub && (
                    <tr class="sub">
                      <td>全部記録できている機能だけ</td>
                      {cells(r.clean)}
                      <td class="n">—</td>
                    </tr>
                  )}
                </>
              );
            })}
          </tbody>
        </table>
      </div>
      {small.length > 0 && (
        <details class="fold">
          <summary>
            FP が小さい機能を確かめる（FP {SMALL_FP}未満・{num(small.length)}件）
          </summary>
          <p class="spend-note">
            規模が数 FP しかない機能です。機能の切り分け（ほかの機能の一部ではないか）や FP の数え方が、ほかの機能とそろっているかを確かめるための一覧です。内訳は、要件定義書から数えた機能の種類ごとの個数です。
          </p>
          <div class="scroll">
            <table class="mid-t">
              <thead>
                <tr>
                  <th>機能</th>
                  <th>リポジトリ</th>
                  <th class="n">FP</th>
                  <th>内訳</th>
                  <th class="n">AI 使用料</th>
                </tr>
              </thead>
              <tbody>
                {small.map((p) => {
                  const fd = p.f.fpDetail;
                  return (
                    <tr>
                      <td>
                        {name(p.f)}
                        {p.f.description !== null && <small>{p.f.description}</small>}
                      </td>
                      <td>{p.f.project}</td>
                      <td class="n">{p.fp}</td>
                      <td>{fd === null ? "—" : `入力 ${fd.ei}・出力 ${fd.eo}・照会 ${fd.eq}・内部データ ${fd.ilf}・外部データ ${fd.eif}（複雑さ ${fd.complexity}）`}</td>
                      <td class="n">{money(p.cost)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </details>
      )}
      <details class="fold">
        <summary>グラフの値を表で見る（{num(pts.length)}件）</summary>
        <div class="scroll">
          <table class="mid-t">
            <thead>
              <tr>
                <th>機能</th>
                <th>リポジトリ</th>
                <th class="n">FP（区分）</th>
                <th class="n">AI 使用料</th>
                <th>記録の抜け</th>
              </tr>
            </thead>
            <tbody>
              {pts.map((p) => (
                <tr>
                  <td>{name(p.f)}</td>
                  <td>{p.f.project}</td>
                  <td class="n">{`${p.fp}（${p.cls ?? "—"}）`}</td>
                  <td class="n">{money(p.cost)}</td>
                  <td>{p.gap > 0 ? gapText(p) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

/** リポジトリの、方法ごとの見積もり（全部・完了分）と実際 */
function projectRows(d: ResearchData, project: string) {
  const fs = d.features.filter((f) => f.project === project && f.removedAt === null);
  const done = costComparison(d.features, project);
  return ESTIMATE_METHODS.map((m) => {
    const est = fs.filter((f) => f.estCost[m] !== undefined);
    return {
      m,
      n: est.length,
      totalMicro: est.reduce((a, f) => a + (f.estCost[m]?.micro ?? 0), 0),
      // 見積もった機能と同じ機能の、ここまでの実際（作業中の分も含む）。ほかの機能の実際と並べないため
      actualMicro: est.reduce((a, f) => a + (f.actual?.costMicro ?? 0), 0),
      worked: est.filter((f) => (f.actual?.sessions ?? 0) > 0).length,
      done: done.find((r) => r.method === m),
    };
  });
}

/** 畳んだ状態でも見える、リポジトリの見積もり（ACEM 独自・論文）と実際 */
function ProjectSummary({ d, project, spentMicro }: { d: ResearchData; project: string; spentMicro: number }) {
  const { money } = moneyFormat();
  const rows = projectRows(d, project);
  const own = rows.find((r) => r.m === "fp_acem");
  const paper = rows.find((r) => r.m === "fp_acem_paper");
  const features = d.features.filter((f) => f.project === project && f.removedAt === null);
  return (
    <summary>
      <span class="proj-name">
        {project}
        <small>
          機能 {num(features.length)}件・完了 {num(features.filter(isDone).length)}件
        </small>
      </span>
      <span class="proj-acem">
        {own?.done !== undefined ? (
          <>
            ACEM <b>{money(own.done.estimatedMicro)}</b> ／ 実際 <b>{money(own.done.actualMicro)}</b>（{times(own.done.ratio)}）
            <small>
              完了・確定 {num(own.done.n)}件で比較{paper?.done !== undefined ? `・論文どおり ${money(paper.done.estimatedMicro)}（${times(paper.done.ratio)}）` : ""}
            </small>
          </>
        ) : own !== undefined && own.n > 0 ? (
          // 完成した機能がまだない：見積もった機能の分だけの実際と並べ、ほかの機能の実際は分けて書く
          <>
            ACEM <b>{money(own.totalMicro)}</b>
            {paper !== undefined && paper.n > 0 && <> ／ 論文どおり <b>{money(paper.totalMicro)}</b></>}
            <small>
              見積もった {num(own.n)}機能の実際はここまで {money(own.actualMicro)}（手を付けた {num(own.worked)}件・完成 0件）
            </small>
            <small>ほかの機能の実際 {money(Math.max(0, spentMicro - own.actualMicro))}（ACEM の見積もりより前に着手）</small>
          </>
        ) : (
          <>
            ここまでの実際 <b>{money(spentMicro)}</b>
            <small>ACEM の見積もりはまだありません</small>
          </>
        )}
      </span>
    </summary>
  );
}

/** リポジトリの、方法ごとの式と数値（規模の合計 × 係数 × 単価） */
function ProjectFormulas({ d, project }: { d: ResearchData; project: string }) {
  const { money } = moneyFormat();
  const price = d.pricing[project];
  const fs = d.features.filter((f) => f.project === project && f.removedAt === null);
  // トークン → 金額（今の単価で。保存した見積もりは見積もった日の単価なので、少し違うことがある）
  const priced = (tin: number, tout: number) =>
    price === undefined ? "" : ` → 入力 ${money((tin * price.inputPerMtok) / 1_000_000)} ＋ 出力 ${money((tout * price.outputPerMtok) / 1_000_000)}`;
  return (
    <div class="scroll">
      <table class="mid-t formula">
        <thead>
          <tr>
            <th>方法</th>
            <th>このリポジトリでの計算</th>
            <th class="n">見積もり（全部）</th>
          </tr>
        </thead>
        <tbody>
          {ESTIMATE_METHODS.map((m) => {
            const info = METHOD_INFO[m];
            const est = fs.filter((f) => f.latestBeforeStart[m] !== undefined);
            if (est.length === 0) return null;
            const tokIn = est.reduce((a, f) => a + (f.latestBeforeStart[m]?.est_tokens_in ?? 0), 0);
            const tokOut = est.reduce((a, f) => a + (f.latestBeforeStart[m]?.est_tokens_out ?? 0), 0);
            const micro = fs.reduce((a, f) => a + (f.estCost[m]?.micro ?? 0), 0);
            let calc: Child = info?.formula ?? "";
            if (info?.kind !== undefined && info.unit !== undefined) {
              const size = est.reduce((a, f) => a + ((info.unit === "fp" ? f.fp : f.storyPoints) ?? 0), 0);
              const g = usedGamma(d, info.kind, info.unit, price?.model ?? null);
              const factors = [g === undefined ? null : `γ（入力 ${num(Math.round(Number(g["gamma_in"])))}・出力 ${num(Math.round(Number(g["gamma_out"])))}）`, g?.["rf"] == null ? null : `RF ${Number(g["rf"]).toFixed(2)}`, g?.["cf"] == null ? null : `CF ${Number(g["cf"]).toFixed(2)}`, info.unit === "sp" && info.kind === "paper" ? "CW（区分ごと）" : null].filter((x) => x !== null);
              calc = (
                <>
                  {info.unit === "fp" ? "FP" : "SP"} 合計 {num(size)} × {factors.join(" × ")}
                  <small>
                    ＝ 入力 {bigTok(tokIn)}・出力 {bigTok(tokOut)} トークン（{num(est.length)}機能）{priced(tokIn, tokOut)}
                  </small>
                </>
              );
            } else if (m === "bottomup") {
              calc = (
                <>
                  AI が答えたトークン数の合計
                  <small>
                    ＝ 入力 {bigTok(tokIn)}・出力 {bigTok(tokOut)} トークン（{num(est.length)}機能）{priced(tokIn, tokOut)}
                  </small>
                </>
              );
            } else {
              const r = latestPromptRates(d, project);
              const prompts = est.reduce((a, f) => a + (f.latestBeforeStart[m]?.est_prompts ?? 0), 0);
              calc =
                r === null ? (
                  <>
                    {info?.formula}
                    <small>{num(est.length)}機能</small>
                  </>
                ) : (
                  <>
                    指示 合計 {num(Math.round(prompts))}回 × 1回あたり {r.costPerPromptMicro === null ? "—（実績なし。AI が出した見積もりで代える）" : money(r.costPerPromptMicro)}
                    <small>
                      X回 ＝ {promptCounts(r)}。1回あたりは{r.costSource === "project" ? "このリポジトリ" : "全体"}の実績（{num(est.length)}機能）
                    </small>
                  </>
                );
            }
            return (
              <tr>
                <td>{METHOD_LABEL[m]}</td>
                <td>{calc}</td>
                <td class="n">{money(micro)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {price !== undefined && (
        <p class="spend-note after-note">
          係数は、機能ごとに見積もった時点（着手前）の値なので、今の係数とは少し違うことがあります。金額は今の単価で計算しています。
          単価（{modelLabel(price.model)}、100万トークンあたり）：入力 {money(price.inputPerMtok)}
          {price.cacheReadShare !== null && `（入力の ${percent(price.cacheReadShare)} がキャッシュの読み込みなので、通常の ${money(price.listInputPerMtok)} より安い）`}・出力 {money(price.outputPerMtok)}
        </p>
      )}
    </div>
  );
}

/** 3. リポジトリごと：見積もりと実際の比較、式と数値、機能ごとの表 */
function ProjectsSection({ d }: { d: ResearchData }) {
  const { money } = moneyFormat();
  const spentOf = (p: string) => d.features.filter((f) => f.project === p).reduce((a, f) => a + (f.actual?.costMicro ?? 0), 0);
  const projects = [...new Set(d.features.map((f) => f.project))].sort((a, b) => spentOf(b) - spentOf(a));
  return (
    <section aria-labelledby="feat-h">
      <Explain kind="section" heading={<h2 id="feat-h">リポジトリごとの見積もりと実際</h2>}>
        <p class="spend-note">
          見積もりは、着手前に出した最後のもの。比べるのは、完了・確定した機能だけです（作業中の機能は「途中」）。見積もりのトークンは、見積もった日の単価で金額にしています。※は、見積もった時点ではモデルが分からず、あとから実績の主なモデルの単価で換算したものです。
        </p>
      </Explain>
      {projects.length === 0 && <p class="empty">まだ WBS を作ったリポジトリがありません。</p>}
      {projects.map((p) => {
        const rows = d.features.filter((f) => f.project === p);
        const pr = projectRows(d, p);
        const anonId = rows[0]?.projectAnonId;
        const unlisted = d.projects.find((x) => x.anonId === anonId)?.unlistedCostMicro ?? 0;
        const sum = pr.find((r) => r.m === "bottomup")?.done;
        return (
          <details class="proj">
            <ProjectSummary d={d} project={p} spentMicro={spentOf(p)} />
            <div class="proj-body">
              <h3>方法ごとの見積もりと実際</h3>
              <div class="scroll">
                <table class="mid-t methods">
                  <thead>
                    <tr>
                      <th>方法</th>
                      <th class="n">見積もり（全部）</th>
                      <th class="n">同じ機能の実際（ここまで）</th>
                      <th class="n">完了した機能の見積もり</th>
                      <th class="n">完了した機能の実際</th>
                      <th class="n">差（実際−見積もり）</th>
                      <th class="n">実際÷見積もり</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pr
                      .filter((r) => r.n > 0)
                      .map((r) => (
                        <tr>
                          <td>{METHOD_LABEL[r.m]}</td>
                          <td class="n">
                            {money(r.totalMicro)}
                            <small>{num(r.n)}機能</small>
                          </td>
                          <td class="n">
                            {money(r.actualMicro)}
                            <small>手を付けた {num(r.worked)}件</small>
                          </td>
                          <td class="n">{r.done === undefined ? "—" : money(r.done.estimatedMicro)}</td>
                          <td class="n">
                            {r.done === undefined ? "—" : money(r.done.actualMicro)}
                            {r.done !== undefined && <small>{num(r.done.n)}件</small>}
                          </td>
                          <td class="n">{r.done === undefined ? "—" : diff(money, r.done.actualMicro - r.done.estimatedMicro)}</td>
                          <td class="n">{times(r.done?.ratio ?? null)}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>

              <h3>計算式と数値</h3>
              <ProjectFormulas d={d} project={p} />

              <details class="fold">
                <summary>機能ごとの金額</summary>
                <div class="scroll">
                  <table class="wide-t">
                    <thead>
                      <tr>
                        <th>機能</th>
                        <th>状態</th>
                        {ESTIMATE_METHODS.map((m) => (
                          <th class="n">{METHOD_LABEL[m]}</th>
                        ))}
                        <th class="n">実際</th>
                        <th class="n">差（ボトムアップ）</th>
                        <th class="n">実際÷ボトムアップ</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((f) => {
                        const done = isDone(f);
                        const bu = f.estCost["bottomup"];
                        const act = f.actual?.costMicro ?? null;
                        return (
                          <tr class={done ? undefined : "partial"}>
                            <td>{f.name ?? "（復号できません）"}</td>
                            <td class="state">{featureStatus(f)}</td>
                            {ESTIMATE_METHODS.map((m) => {
                              const e = f.estCost[m];
                              return <td class="n">{e === undefined ? "—" : `${money(e.micro)}${e.repriced ? "※" : ""}`}</td>;
                            })}
                            <td class="n">
                              {act === null ? "—" : money(act)}
                              {act !== null && !done && <small>途中</small>}
                            </td>
                            <td class="n">{done && bu !== undefined && act !== null ? diff(money, act - bu.micro) : "—"}</td>
                            <td class="n">{done && bu !== undefined && act !== null && bu.micro > 0 ? times(act / bu.micro) : "—"}</td>
                          </tr>
                        );
                      })}
                      {unlisted > 0 && (
                        <tr class="unlisted">
                          <td>一覧にない作業</td>
                          <td class="state">—</td>
                          <td class="n" colspan={ESTIMATE_METHODS.length} />
                          <td class="n">{money(unlisted)}</td>
                          <td class="n" colspan={2}>
                            <small>どの機能にも割り当てられなかった分。合計には入れていません</small>
                          </td>
                        </tr>
                      )}
                    </tbody>
                    {sum !== undefined && (
                      <tfoot>
                        <tr>
                          <td>合計（完了・確定 {num(sum.n)}件）</td>
                          <td />
                          <td class="n">{money(sum.estimatedMicro)}</td>
                          <td class="n" colspan={ESTIMATE_METHODS.length - 1} />
                          <td class="n">{money(sum.actualMicro)}</td>
                          <td class="n">{diff(money, sum.actualMicro - sum.estimatedMicro)}</td>
                          <td class="n">{times(sum.ratio)}</td>
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              </details>

              <details class="fold">
                <summary>機能ごとのトークン（見積もりと実績）</summary>
                <div class="scroll">
                  <table class="wide-t">
                    <thead>
                      <tr>
                        <th>機能</th>
                        <th>状態</th>
                        <th class="n">FP</th>
                        <th class="n">SP</th>
                        {ESTIMATE_METHODS.map((m) => (
                          <th class="n">{METHOD_LABEL[m]}</th>
                        ))}
                        <th class="n">実際の入力</th>
                        <th class="n">実際の出力</th>
                        <th class="n">実際のコスト</th>
                        <th class="n">うち1回目</th>
                        <th class="n">作業時間</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((x) => (
                        <tr>
                          <td>
                            {x.name ?? "（復号できません）"}
                            <small>
                              {[x.domain, x.startedAtEstimate ? "見積もり前に着手済み" : null, x.bottomupMinutes === null ? null : `ボトムアップ ${duration(x.bottomupMinutes * 60)}`]
                                .filter((v) => v !== null)
                                .join("・")}
                            </small>
                          </td>
                          <td class="state">{featureStatus(x)}</td>
                          <td class="n">{x.fp === null ? "—" : `${x.fp}（${x.complexity}）`}</td>
                          <td class="n">{x.storyPoints ?? "—"}</td>
                          {ESTIMATE_METHODS.map((m) => (
                            <EstimateCell f={x} method={m} />
                          ))}
                          <td class="n">{x.actual === null ? "—" : num(x.actual.tokensIn)}</td>
                          <td class="n">{x.actual === null ? "—" : num(x.actual.tokensOut)}</td>
                          <td class="n">
                            {x.actual === null ? "—" : money(x.actual.costMicro)}
                            {x.actual?.mainModel != null && <small>{modelLabel(x.actual.mainModel)}</small>}
                          </td>
                          <td class="n">{x.actual === null || !x.actual.baseKnown ? "—" : num(x.actual.baseTokensIn + x.actual.baseTokensOut)}</td>
                          <td class="n">{x.actual === null ? "—" : duration(x.actual.activeSeconds)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>

              <details class="fold">
                <summary>機能ごとのプロンプト・AI と人の時間・行数</summary>
                <p class="spend-note">
                  AI の時間は、プロンプトを送ってから返答が終わるまでの時間から、許可を待っていた時間を除いたもの。監督時間は、返答が終わってから次のプロンプトを送るまでの時間です（30分を超える間は休憩として除く）。
                </p>
                <div class="scroll">
                  <table class="wide-t prompts">
                    <thead>
                      <tr>
                        <th>機能</th>
                        <th>状態</th>
                        <th class="n">FP</th>
                        <th class="n">SP</th>
                        <th class="n">プロンプト</th>
                        <th class="n">うち新規／やり直し／仕様変更</th>
                        <th class="n">1プロンプトあたりのトークン</th>
                        <th class="n">1プロンプトあたりの問い合わせ</th>
                        <th class="n">AI の時間</th>
                        <th class="n">監督時間（1回あたり）</th>
                        <th class="n">行数</th>
                        <th>言語</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((x) => {
                        const a = x.actual;
                        const t = a?.tokensPerPrompt ?? null;
                        const sv = a?.supervise ?? null;
                        const ai = a?.ai ?? null;
                        return (
                          <tr>
                            <td>{x.name ?? "（復号できません）"}</td>
                            <td class="state">{featureStatus(x)}</td>
                            <td class="n">{x.fp === null ? "—" : `${x.fp}（${x.complexity}）`}</td>
                            <td class="n">{x.storyPoints ?? "—"}</td>
                            <td class="n">{a?.prompts == null ? "—" : num(a.prompts)}</td>
                            <td class="n">{a?.promptsNew == null ? "—" : `${num(a.promptsNew)}／${num(a.promptsHumanFix ?? 0)}／${num(a.promptsSpecChange ?? 0)}`}</td>
                            <td class="n">
                              {t === null ? "—" : `${num(Math.round(t.mean))} ± ${num(Math.round(t.sd))}`}
                              {t !== null && <small>中央値 {num(Math.round(t.median))}</small>}
                            </td>
                            <td class="n">{a?.requestsPerPrompt == null ? "—" : a.requestsPerPrompt.toFixed(1)}</td>
                            <td class="n">
                              {ai === null ? "—" : secs(ai.seconds)}
                              {ai !== null && (
                                <small>
                                  許可待ち {secs(ai.permissionWaitSeconds)}
                                  {ai.estimatedTurns + ai.unknownTurns > 0 && `・中断 ${num(ai.estimatedTurns + ai.unknownTurns)}回`}
                                </small>
                              )}
                            </td>
                            <td class="n">
                              {sv === null ? "—" : `中央値 ${secs(sv.median)}`}
                              {sv !== null && <small>合計 {secs(sv.totalSeconds)}・{num(sv.count)}回</small>}
                            </td>
                            <td class="n">{a?.linesAdded == null ? "—" : `+${num(a.linesAdded)} / −${num(a.linesDeleted ?? 0)}`}</td>
                            <td>
                              {a === null || a.langLines.length === 0
                                ? "—"
                                : a.langLines
                                    .slice(0, 3)
                                    .map((l) => `${l.language} ${num(l.additions + l.deletions)}`)
                                    .join("、")}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </details>
            </div>
          </details>
        );
      })}
    </section>
  );
}

function EstimateCell({ f, method }: { f: ResearchFeature; method: string }) {
  const e = f.latestBeforeStart[method];
  if (e === undefined) return <td class="n">—</td>;
  const a = f.actual;
  const done = a !== null && f.finalizedAt !== null;
  // プロンプト回数の見積もりはトークン数を持たない（回数・コスト・監督時間だけ）ので、回数どうしで比べる
  if (method === "prompt") {
    if (e.est_prompts == null) return <td class="n">—</td>;
    const err = done && a.prompts !== null ? mre(e.est_prompts, a.prompts) : null;
    return (
      <td class="n">
        {Number(e.est_prompts.toFixed(1))}回
        {err !== null && <small>誤差 {percent(err)}</small>}
      </td>
    );
  }
  const est = (e.est_tokens_in ?? 0) + (e.est_tokens_out ?? 0);
  const err = done ? mre(est, a.tokensIn + a.tokensOut) : null;
  return (
    <td class="n">
      {num(est)}
      {err !== null && <small>誤差 {percent(err)}</small>}
    </td>
  );
}

/** 毎日の集計（機能ごとの実績など）の最後の時刻と、今すぐ始めるボタン */
export interface RefreshState {
  csrf: string;
  /** feature_actuals を最後に書いた時刻。まだなければ null */
  lastAt: string | null;
  /** ボタンを押した直後か */
  started: boolean;
  /** FP の数え直し（ADR 0035）を積んだ直後なら、積んだプロジェクトの数 */
  fpQueued?: number | null;
}

function RefreshForm({ r }: { r: RefreshState }) {
  return (
    <form class="refresh" method="post" action="/admin/refresh">
      <input type="hidden" name="csrf" value={r.csrf} />
      {r.started ? (
        <p class="started" role="status">
          集計を始めました。1〜2分後に読み込み直すと反映されます。
        </p>
      ) : (
        <p>最後の集計：{r.lastAt === null ? "まだありません" : jpDateTime(r.lastAt)}（毎日1回、自動でも集計します）</p>
      )}
      <button type="submit">今すぐ集計する</button>
    </form>
  );
}

/** これまでのプロジェクトの FP を IFPUG の手順で数え直す（ADR 0035）。AI の利用料がかかる */
function FpMeasureForm({ r }: { r: RefreshState }) {
  return (
    <form class="refresh" method="post" action="/admin/fp-measure">
      <input type="hidden" name="csrf" value={r.csrf} />
      {r.fpQueued != null ? (
        <p class="started" role="status">
          {r.fpQueued === 0 ? "数え直すプロジェクトはありませんでした。" : `${r.fpQueued}件のプロジェクトの数え直しを積みました。数分後に CSV の ifpug_ 列に入ります。`}
        </p>
      ) : (
        <p>FP を IFPUG の手順で数え直します。まだ数えていないプロジェクトだけで、AI の利用料がかかります。これまでの FP は残ります</p>
      )}
      <button type="submit">FP を数え直す</button>
    </form>
  );
}

/** 「あといくら」「あと何日」の予測：リポジトリごとの最新の1行（記録のないリポジトリは出さない） */
function latestForecasts(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  const seen = new Set<string>();
  const out: Record<string, unknown>[] = [];
  for (const r of [...rows].sort((a, b) => String(b["as_of"]).localeCompare(String(a["as_of"])))) {
    const p = String(r["project"]);
    if (seen.has(p)) continue;
    seen.add(p);
    if (Number(r["spent_micro"]) > 0 || Number(r["open_tasks"]) + Number(r["done_tasks"]) > 0) out.push(r);
  }
  return out.sort((a, b) => Number(b["spent_micro"]) - Number(a["spent_micro"]));
}

const TOC: [string, string][] = [
  ["acc-h", "当たり具合"],
  ["gamma-h", "計算式と係数"],
  ["feat-h", "リポジトリごと"],
  ["count-h", "データの量"],
  ["other-h", "そのほかの分析"],
  ["log-h", "記録"],
];

export function ResearchPage({ d, refresh }: { d: ResearchData; refresh?: RefreshState }) {
  const { money } = moneyFormat();
  const forecasts = latestForecasts(d.forecasts);
  return (
    <div class="page admin">
      <AdminNav current="research" />
      <Explain kind="page" heading={<h1 class="title">研究データ</h1>}>
        <p class="lead">
          ACEM の検証に使う、見積もりと実績のすべてです。機能の名前は復号して表示しています。外部には出さないでください。この画面は運営者だけに見えています。
        </p>
      </Explain>
      <p class="downloads">
        <a href="/admin/research.csv">機能ごとの表を CSV で保存</a>
        <a href="/admin/research.json">すべてを JSON で保存</a>
      </p>
      {refresh !== undefined && <RefreshForm r={refresh} />}
      {refresh !== undefined && <FpMeasureForm r={refresh} />}
      <nav class="toc" aria-label="この画面の中">
        {TOC.map(([id, label]) => (
          <a href={`#${id}`}>{label}</a>
        ))}
      </nav>

      <AccuracySection d={d} />
      <FormulaSection d={d} />
      <ProjectsSection d={d} />

      <section aria-labelledby="count-h">
        <h2 id="count-h">データの集まり具合</h2>
        {COUNT_GROUPS.map(([title, items]) => (
          <>
            <h3>{title}</h3>
            <ul class="counts">
              {items.map(([k, label]) => (
                <li>
                  <b>{num(d.counts[k] ?? 0)}</b>
                  <span>{label}</span>
                </li>
              ))}
            </ul>
          </>
        ))}
      </section>

      <section aria-labelledby="other-h">
        <h2 id="other-h">そのほかの分析</h2>

        <h3>分類の当たり具合</h3>
        <p class="spend-note">
          Issue・PR の種類と分野を、ルールと Jev の両方で判定して残しています。両方が答えたものの一致率が、ルールの正しさの目安です。ルールで決まらなかったものだけ、確信度0.6以上の Jev の値で埋めています。
        </p>
        <div class="scroll">
          <table class="mid-t">
            <thead>
              <tr>
                <th>項目</th>
                <th class="n">判定した Issue・PR</th>
                <th class="n">ルールで決まった</th>
                <th class="n">Jev が答えた</th>
                <th class="n">両方が答えた</th>
                <th class="n">一致率</th>
              </tr>
            </thead>
            <tbody>
              {d.classification.fields.map((c) => (
                <tr>
                  <td>{c.field === "task_type" ? "種類（bug・feature など）" : "分野（auth・ui など）"}</td>
                  <td class="n">{num(c.items)}</td>
                  <td class="n">{num(c.ruleDecided)}</td>
                  <td class="n">{num(c.jevAnswered)}</td>
                  <td class="n">{num(c.bothDecided)}</td>
                  <td class="n">{c.bothDecided === 0 ? "—" : percent(c.agree / c.bothDecided)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p class="spend-note">
          Jev の値で埋めた Issue・PR：{num(d.classification.filledByJev)}件。エージェントの完了の申告（MCP）：{num(d.classification.agent.reports)}件
          {d.classification.agent.domainCompared > 0 &&
            `、そのうち分野が WBS の分野と一致：${percent(d.classification.agent.domainAgree / d.classification.agent.domainCompared)}（${num(d.classification.agent.domainCompared)}件中）`}
          {d.classification.agent.taskTypes.length > 0 && `。申告された種類：${d.classification.agent.taskTypes.map((t) => `${t.taskType} ${t.n}件`).join("、")}`}
        </p>

        <h3>予測モデル</h3>
        {d.predictionModels.length === 0 ? (
          <p class="empty">まだ学習していません。確定した機能が200件たまると、FP・SP・分野・モデルからトークン数を予測するモデルを学習します。</p>
        ) : (
          <div class="scroll">
            <table class="mid-t">
              <thead>
                <tr>
                  <th>学習した日</th>
                  <th>方法</th>
                  <th class="n">学習／検証</th>
                  <th class="n">MMRE</th>
                  <th class="n">MdMRE</th>
                  <th class="n">PRED(25)</th>
                </tr>
              </thead>
              <tbody>
                {d.predictionModels.map((m) => (
                  <tr>
                    <td>{jpDate(String(m["trained_at"]))}</td>
                    <td>{String(m["method_version"])}</td>
                    <td class="n">
                      {num(Number(m["train_size"]))}／{num(Number(m["test_size"]))}
                    </td>
                    <td class="n">{ratioText(m["mmre"] === null ? null : Number(m["mmre"]))}</td>
                    <td class="n">{ratioText(m["mdmre"] === null ? null : Number(m["mdmre"]))}</td>
                    <td class="n">{ratioText(m["pred25"] === null ? null : Number(m["pred25"]))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <h3>言語ごとの FP の係数（1 FP あたりの行数）</h3>
        <p class="spend-note">
          全機能が完了し30日作業がなかったプロジェクトについて、GitHub のコミットごとの行数を足し上げた最終の行数を、FP（未調整）で割った値です。文書・設定・データの行は数えません。言語ごとの係数は、その言語がコードの8割以上を占めるプロジェクトの中央値です（ほかは「混在」）。
        </p>
        {d.fpFactors.length === 0 ? (
          <p class="empty">まだ出せません。測り終えたプロジェクト：{num(d.projectSizes.length)}件。</p>
        ) : (
          <div class="scroll">
            <table class="mid-t">
              <thead>
                <tr>
                  <th>言語</th>
                  <th class="n">プロジェクト</th>
                  <th class="n">テスト除く（中央値）</th>
                  <th class="n">テスト込み（中央値）</th>
                </tr>
              </thead>
              <tbody>
                {d.fpFactors.map((f) => (
                  <tr>
                    <td>{f.language}</td>
                    <td class="n">{num(f.projects)}</td>
                    <td class="n">{lpf(f.medianLinesPerFp)}</td>
                    <td class="n">{lpf(f.medianLinesPerFpWithTests)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {d.projectSizes.length > 0 && (
          <details class="fold">
            <summary>プロジェクトごとの規模</summary>
            <div class="scroll">
              <table class="mid-t">
                <thead>
                  <tr>
                    <th>リポジトリ</th>
                    <th>言語</th>
                    <th>行数（うちテスト）</th>
                    <th class="n">FP</th>
                    <th class="n">テスト除く</th>
                    <th class="n">テスト込み</th>
                    <th class="n">バイト／行</th>
                    <th>測った日</th>
                  </tr>
                </thead>
                <tbody>
                  {d.projectSizes.map((s) => (
                    <tr>
                      <td>{s.project}</td>
                      <td>{s.dominantLanguage ?? "混在"}</td>
                      <td>
                        {s.languages
                          .filter((l) => l.lines > 0)
                          .sort((a, b) => b.lines - a.lines)
                          .map((l) => (
                            <div>
                              {l.language} {num(l.lines)}（{num(l.testLines)}）
                            </div>
                          ))}
                      </td>
                      <td class="n">
                        {s.fp === null ? "—" : num(s.fp)}
                        {s.fpMissing > 0 && `（${num(s.fpMissing)}件なし）`}
                      </td>
                      <td class="n">{lpf(s.linesPerFp)}</td>
                      <td class="n">{lpf(s.linesPerFpWithTests)}</td>
                      <td class="n">{s.bytesPerLine ?? "—"}</td>
                      <td>
                        {jpDate(s.measuredAt)}
                        {(s.historyTruncated || s.treeTruncated) && "（途中まで）"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        )}
      </section>

      <section aria-labelledby="log-h">
        <h2 id="log-h">記録</h2>
        <h3 id="fc-h">「あといくら」「あと何日」の予測（リポジトリごとの最新）</h3>
        {forecasts.length === 0 ? (
          <p class="empty">まだ記録がありません。毎日1回記録します。</p>
        ) : (
          <div class="scroll">
            <table class="mid-t">
              <thead>
                <tr>
                  <th>リポジトリ</th>
                  <th>日付</th>
                  <th class="n">ここまで</th>
                  <th class="n">あと</th>
                  <th class="n">あと何日</th>
                  <th class="n">残り／完了</th>
                  <th>方法</th>
                </tr>
              </thead>
              <tbody>
                {forecasts.map((r) => (
                  <tr>
                    <td>{String(r["project"])}</td>
                    <td>{String(r["as_of"])}</td>
                    <td class="n">{money(Number(r["spent_micro"]))}</td>
                    <td class="n">{r["remaining_micro"] === null ? "—" : money(Number(r["remaining_micro"]))}</td>
                    <td class="n">{r["days_left"] === null ? "—" : Number(r["days_left"]).toFixed(1)}</td>
                    <td class="n">
                      {num(Number(r["open_tasks"]))}／{num(Number(r["done_tasks"]))}
                    </td>
                    <td>{String(r["method_version"])}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p class="spend-note after-note">日ごとの記録は、すべて JSON の書き出しに入っています。記録のないリポジトリ（金額も機能もないもの）は出していません。</p>

        <details class="fold">
          <summary>WBS の作成の記録（{num(d.wbsVersions.length)}件）</summary>
          {d.wbsVersions.length === 0 ? (
            <p class="empty">まだ記録がありません。</p>
          ) : (
            <div class="scroll">
              <table class="mid-t">
                <thead>
                  <tr>
                    <th>日時</th>
                    <th>リポジトリ</th>
                    <th>種類</th>
                    <th>結果</th>
                    <th class="n">文書</th>
                    <th class="n">文字量</th>
                    <th>モデル</th>
                    <th>プロンプトの版</th>
                  </tr>
                </thead>
                <tbody>
                  {d.wbsVersions.map((v) => (
                    <tr>
                      <td>{jpDateTime(String(v["created_at"]))}</td>
                      <td>{String(v["project"])}</td>
                      <td>{v["kind"] === "update" ? "差分で更新" : "最初"}</td>
                      <td>
                        {v["status"] === "ok" ? "成功" : v["status"] === "failed" ? "失敗" : String(v["status"])}
                        {v["error_kind"] !== null && <small>{String(v["error_kind"])}</small>}
                      </td>
                      <td class="n">{num(Number(v["docs_count"]))}</td>
                      <td class="n">{num(Number(v["docs_bytes"]))}</td>
                      <td>{String(v["model_id"])}</td>
                      <td>{String(v["prompt_version"])}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </details>

        <details class="fold">
          <summary>要件定義書の差分の確認（{num(d.wbsChecks.length)}件）</summary>
          <p class="spend-note">
            既定のブランチへの push から1時間後に、要件定義書の変更を確かめた記録です。WBS を更新しなかったときも理由を残しています。新しい文書は、最初に WBS を作るときと同じ点数の基準で拾います。
          </p>
          {d.wbsChecks.length === 0 ? (
            <p class="empty">まだ記録がありません。</p>
          ) : (
            <div class="scroll">
              <table class="mid-t">
                <thead>
                  <tr>
                    <th>日時</th>
                    <th>リポジトリ</th>
                    <th>結果</th>
                    <th class="n">変更されたファイル</th>
                    <th class="n">文書の変更</th>
                    <th class="n">新しい文書（採用／候補）</th>
                  </tr>
                </thead>
                <tbody>
                  {d.wbsChecks.map((c) => (
                    <tr>
                      <td>{jpDateTime(String(c["checked_at"]))}</td>
                      <td>{String(c["project"])}</td>
                      <td>{WBS_CHECK_LABEL[String(c["outcome"])] ?? String(c["outcome"])}</td>
                      <td class="n">{c["files_changed"] == null ? "—" : num(Number(c["files_changed"]))}</td>
                      <td class="n">{c["doc_changes"] == null ? "—" : num(Number(c["doc_changes"]))}</td>
                      <td class="n">{c["new_doc_candidates"] == null ? "—" : `${num(Number(c["new_docs"]))}／${num(Number(c["new_doc_candidates"]))}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </details>
      </section>
    </div>
  );
}

/** 要件定義書の差分の確認の結果（src/estimate/wbs.ts の WbsCheckOutcome） */
const WBS_CHECK_LABEL: Record<string, string> = {
  updated: "WBS を更新",
  no_doc_changes: "文書の変更なし",
  same_commit: "前回と同じコミット",
  failed: "失敗",
  over_budget: "AI の上限で止めた",
  disabled: "見積もりが止まっている",
  no_wbs: "WBS がない",
  no_repo: "リポジトリが外れている",
};

const OUTCOME: Record<string, string> = { allowed: "閲覧", denied: "拒否（運営者ではない）", reauth: "ログインし直しを要求" };

export function AccessPage({ rows, reauthHours }: { rows: AuditRow[]; reauthHours: number }) {
  return (
    <div class="page admin">
      <AdminNav current="access" />
      <Explain kind="page" heading={<h1 class="title">アクセスの記録</h1>}>
        <p class="lead">
          運営者の画面を開いた記録と、運営者でない人が開こうとした記録です（新しい順に50件）。見覚えのない「拒否」があれば、そのアカウントを確認してください。
        </p>
        <p class="spend-note">
          運営者は、GitHub の数値の ID とログイン名の両方が設定と一致する人だけです。ログインから{reauthHours}時間を過ぎると、GitHub でログインし直してもらいます。IP は鍵付きのハッシュで記録しています。
        </p>
      </Explain>
      <section>
        {rows.length === 0 ? (
          <p class="empty">まだ記録がありません。</p>
        ) : (
          <div class="scroll">
          <table>
            <thead>
              <tr>
                <th>日時</th>
                <th>アカウント</th>
                <th>結果</th>
                <th class="wide">ページ</th>
                <th class="wide">IP（ハッシュ）</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr class={r.outcome === "denied" ? "denied" : undefined}>
                  <td>{jpDateTime(r.at)}</td>
                  <td>{r.githubLogin ?? "—"}</td>
                  <td>{OUTCOME[r.outcome] ?? r.outcome}</td>
                  <td class="wide">{r.path}</td>
                  <td class="wide">{r.ipHash ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </section>
    </div>
  );
}
