import { Illustration } from "./illustration.tsx";

/**
 * ファーストビューの次：よくある悩みと、DeployCast での解決（ユーザーのデザイン見本 2026-10-10 に合わせる）。
 * 大きな問いかけ → 縦の罫線で区切った3列（絵・悩み・DeployCast なら）。枠や背景色では囲まず、罫線と余白で分ける。
 * 絵は public/illustrations/worry-*-(480|800).(avif|webp)（元は 1536×1024 の PNG。白背景。「3つの数字」の絵と同じ質感）。
 * 悩みの文と、その下の区切り線の高さを3列でそろえるため、列の中身は subgrid で行をそろえる。
 */
export const worriesCss = `
.worries{max-width:1536px!important;margin:0 auto;padding:120px clamp(24px,5vw,76px) 140px!important;color:#0b1321}
.worries .head{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,400px);gap:48px;align-items:end;margin:0 0 72px}
.worries h2{font-size:76px;line-height:1.12;font-weight:800;letter-spacing:-.05em;margin:0}
.worries h2 span{display:inline-block}
.worries .answer{font-size:19px;line-height:1.8;color:#5b6980;margin:0 0 10px}
.worries .answer b{color:#0b1321}
.worries .cols{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));grid-template-rows:auto auto auto;border-top:1px solid #cdd6e2;margin:0;padding:0;list-style:none}
.worries .col{display:grid;grid-row:span 3;grid-template-rows:subgrid;grid-template-columns:minmax(0,1fr);min-width:0;padding:0 40px;border-left:1px solid #cdd6e2}
.worries .col:first-child{border-left:0;padding-left:0}
.worries .col:last-child{padding-right:0}
.worries .art{min-width:0;aspect-ratio:3/2;display:flex;align-items:center;justify-content:center;padding:24px 0 8px}
.worries .art img{display:block;width:100%;height:100%;object-fit:contain}
.worries .col:nth-child(2) .art img{transform:scale(1.1)}
.worries .q{display:grid;grid-template-columns:48px minmax(0,1fr);align-items:start;padding:24px 0 32px;border-bottom:1px solid #cdd6e2}
.worries .no{font-size:18px;font-weight:700;color:#0865f5;font-variant-numeric:tabular-nums;line-height:1.9}
.worries .label{display:block;font-size:13px;font-weight:700;color:#718098;margin:0 0 8px;letter-spacing:.04em}
.worries .q p{font-size:23px;line-height:1.6;font-weight:600;margin:0;letter-spacing:-.01em}
.worries .a{padding:28px 0 0 48px}
.worries .a .label{color:#0865f5}
.worries .a p{font-size:16px;line-height:1.9;color:#5b6980;margin:0}
@media(max-width:1100px){
  .worries h2{font-size:56px}
  .worries .col{padding:0 24px}
  .worries .q{grid-template-columns:1fr}
  .worries .no{line-height:1.4;margin-bottom:4px}
  .worries .q p{font-size:19px}
  .worries .a{padding-left:0}
}
/* スマホ：3列をやめ、1つの悩みを「絵と悩み」を横に並べた行＋解決の文にする（縦に積むだけにしない） */
@media(max-width:720px){
  .worries{padding:72px 16px 96px!important}
  .worries .head{grid-template-columns:1fr;gap:16px;margin-bottom:32px}
  .worries h2{font-size:clamp(34px,10vw,44px)}
  .worries .answer{font-size:16px;margin:0}
  .worries .cols{grid-template-columns:1fr;grid-template-rows:none}
  .worries .col{grid-row:auto;grid-template-rows:none;grid-template-columns:minmax(0,1fr) 112px;column-gap:16px;padding:24px 0 32px;border-left:0;border-bottom:1px solid #cdd6e2}
  .worries .col:last-child{border-bottom:0}
  .worries .art{grid-column:2;grid-row:1;padding:0;align-self:start}
  .worries .q{grid-column:1;grid-row:1;padding:0;border:0}
  .worries .q p{font-size:18px}
  .worries .a{grid-column:1 / -1;padding:16px 0 0}
  .worries .a p{font-size:15px}
}
`;

const WORRIES = [
  {
    img: "worry-estimate",
    worry: "これまでの進捗管理は人の工数で見積もるので、AI開発には使えない。",
    solve: "人の工数ではなく、AIの実績で見積もります。要件定義書から作る機能の一覧と、実際に使ったAIの量から、「あといくら」「あと何日」を自動で計算します。",
  },
  {
    img: "worry-tools",
    worry: "AI開発の進捗管理に、既存のツールが使えない。",
    solve: "GitHubとClaude Code・Codex・Antigravityをつなぐだけです。コミットとAIの作業から、どの機能が進んだかを自動で読み取ります。チケットを手で更新する必要はありません。",
  },
  {
    img: "worry-usage",
    worry: "AIをどれだけ使っているか、わからない。",
    solve: "使ったトークンを、手元のPCが自動で数えます。機能ごと・モデルごとに、いくら使ったかがわかります。サブスクなら、APIで払うよりいくら得しているかも出します。",
  },
] as const;

export function Worries() {
  return (
    <section class="worries" aria-labelledby="worries-h">
      <div class="head">
        <h2 id="worries-h">
          <span>こんな悩みは</span>
          <span>ありませんか？</span>
        </h2>
        <p class="answer">
          その悩み、<b>DeployCast</b>で解決します。
        </p>
      </div>
      <ol class="cols">
        {WORRIES.map((w, i) => (
          <li class="col">
            <div class="art" aria-hidden="true">
              <Illustration name={w.img} widths={[480, 800]} sizes="(max-width: 720px) 112px, 30vw" width={1200} height={800} />
            </div>
            <div class="q">
              <span class="no">{String(i + 1).padStart(2, "0")}</span>
              <div>
                <span class="label">悩み</span>
                <p>{w.worry}</p>
              </div>
            </div>
            <div class="a">
              <span class="label">DeployCast なら</span>
              <p>{w.solve}</p>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
