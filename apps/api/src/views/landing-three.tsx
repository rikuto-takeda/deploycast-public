import { Illustration } from "./illustration.tsx";

/** 「3つの数字」を1枚の大きなビジュアルと、区切り線で並べた説明で見せる。 */
export const threeCss = `
.three{max-width:1536px!important;padding:72px clamp(24px,5vw,76px) 140px!important;margin:0 auto;color:#0b1321}
.three .feature{display:grid;grid-template-columns:minmax(0,.8fr) minmax(0,1.2fr);gap:clamp(32px,5vw,80px);align-items:center}
.three h2{font-size:clamp(42px,4.5vw,68px);line-height:1.16;letter-spacing:-.045em;margin:0 0 26px;max-width:9em}
.three .intro{font-size:19px;line-height:1.8;color:#718098;margin:0;max-width:27em}
.three .visual{min-width:0;margin:0}
.three .visual img{display:block;width:100%;height:auto}
.three .metrics{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));margin:60px 0 0;padding:36px 0 0;border-top:1px solid #dce3eb;list-style:none}
.three .metric{min-width:0;padding:0 32px;border-left:1px solid #dce3eb}
.three .metric:first-child{padding-left:0;border-left:0}
.three .metric:last-child{padding-right:0}
.three h3{font-size:28px;line-height:1.3;letter-spacing:-.025em;margin:0 0 14px}
.three .desc{font-size:16px;line-height:1.8;color:#718098;margin:0;max-width:28em}
@media(max-width:1100px){
  .three .feature{grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:28px}
  .three h2{font-size:clamp(38px,4.5vw,50px)}
  .three .metrics{margin-top:40px}
  .three .metric{padding:0 20px}
  .three h3{font-size:23px}
  .three .desc{font-size:15px}
}
@media(max-width:720px){
  .three{padding:48px 16px 96px!important}
  .three .feature{display:flex;flex-direction:column;align-items:stretch;gap:24px}
  .three h2{font-size:clamp(34px,8.5vw,42px);margin-bottom:14px;max-width:none}
  .three .intro{font-size:15px}
  .three .visual{margin:0 -16px}
  .three .metrics{display:block;margin-top:24px;padding-top:0}
  .three .metric,.three .metric:first-child,.three .metric:last-child{display:grid;grid-template-columns:minmax(0,34%) minmax(0,1fr);gap:16px;padding:20px 0;border:0;border-bottom:1px solid #dce3eb}
  .three .metric:last-child{border-bottom:0}
  .three h3{font-size:19px;margin:0}
  .three .desc{font-size:14px;line-height:1.7}
}
`;

const METRICS = [
  {
    title: "ここまでいくら",
    desc: "今日までにAIに使った金額です。どのタスクに、どのモデルで使ったかもわかります。",
  },
  {
    title: "あといくら",
    desc: "残りのタスクに、これまでの実績をもとにした金額を予測します。タスクが終わるたびに、見込みが実績に近づきます。",
  },
  {
    title: "あと何日",
    desc: "最近のペースで続けたときに、すべて終わる日です。期日があれば、間に合いそうかもあわせて出します。",
  },
] as const;

export function ThreeNumbers() {
  return (
    <section class="three" id="numbers" aria-labelledby="three-h">
      <div class="feature">
        <div class="feature-copy">
          <h2 id="three-h">見るのは、3つの数字だけ。</h2>
          <p class="intro">専門用語の表や、細かいグラフを読み解く必要はありません。</p>
        </div>
        <figure class="visual" aria-hidden="true">
          <Illustration name="three-metrics-editorial" widths={[768, 1280]} sizes="(max-width: 720px) 100vw, 60vw" width={1536} height={1024} />
        </figure>
      </div>
      <ul class="metrics">
        {METRICS.map((metric) => (
          <li class="metric">
            <h3>{metric.title}</h3>
            <p class="desc">{metric.desc}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
