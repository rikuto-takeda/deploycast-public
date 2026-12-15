/**
 * トップ：使い続けるほど、次のシステムの見積もりが当たるようになる、を伝えるセクション。
 * 1つのシステムの中で当たるのは当然なので、システムをまたいで実績が活きることを主張にする。
 * 左に一文の主張、右に「システムを作るたびに、はじめの見積もりのずれが小さくなる」図（イメージ。実際のデータではない）。
 * 書くのは今の仕組みだけ（機能の大きさごとのやりとりの回数と、1回あたりの金額・時間は、終わった機能の実績から求め、新しいリポジトリにも使う。ADR 0025。
 * 作業のペースはアカウントごとにも学び、記録の少ない新しいリポジトリに引き継ぐ。ADR 0027）。
 * みんなのデータの話（社外秘の目標）は書かない
 */
export const learnCss = `
.learn{max-width:1536px!important;margin:0 auto;padding:40px clamp(24px,5vw,76px) 160px!important;color:#0b1321}
.learn .top{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:64px;align-items:center}
.learn h2{font-size:48px;line-height:1.2;letter-spacing:-.045em;margin:0 0 20px}
.learn h2 span{display:inline-block}
.learn .body{font-size:18px;line-height:1.8;color:#5b6980;max-width:28em;margin:0}
.learn figure{margin:0}
.learn svg{display:block;width:100%;height:auto}
.learn figcaption{font-size:13px;color:#8a95a8;margin:8px 0 0;text-align:right}
.lp .learn ul.points{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:48px;margin:72px 0 0;padding:40px 0 0;border-top:1px solid #e0e7f0;list-style:none}
.lp .learn ul.points li{margin:0;padding:0}
.learn .points h3{font-size:21px;line-height:1.45;margin:0 0 10px;letter-spacing:-.01em}
.learn .points p{font-size:16px;line-height:1.8;color:#5b6980;margin:0}
@media(max-width:1100px){.learn .top{grid-template-columns:1fr;gap:32px}.learn h2{font-size:44px}.lp .learn ul.points{gap:32px}}
@media(max-width:720px){
  .learn{padding:24px 16px 96px!important}
  .learn h2{font-size:30px}
  .learn .body{font-size:15px}
  .lp .learn ul.points{grid-template-columns:1fr;gap:28px;margin-top:40px;padding-top:28px}
  /* 図が縮むので、図の中の文字は大きめにする（viewBox の単位） */
  .learn svg text{font-size:22px}
  .learn .points h3{font-size:18px}
  .learn .points p{font-size:15px}
}
`;

/**
 * システムを作るたびに、はじめの見積もりのずれ（帯の幅）が小さくなる図。
 * 1つのシステムの中でも、機能が終わるたびに幅は狭まる。2つ目・3つ目は、前の実績を使うので、はじめから幅が狭い
 */
function NextProjectChart() {
  // 3つのシステムを横に並べる。y=150 が実際の金額。start は、はじめの幅の半分
  const projects = [
    { x: 90, label: "1つ目のシステム", start: 105 },
    { x: 290, label: "2つ目", start: 55 },
    { x: 490, label: "3つ目", start: 28 },
  ];
  const w = 160;
  return (
    <svg viewBox="0 0 680 360" role="img" aria-labelledby="learn-chart-t learn-chart-d">
      <title id="learn-chart-t">システムを作るたびに、はじめの見積もりが実際の金額に近づく図</title>
      <desc id="learn-chart-d">1つ目のシステムでは、はじめの見込みの幅が広い。2つ目、3つ目と作るたびに、はじめの幅が狭くなる。</desc>
      <line x1="70" y1="150" x2="660" y2="150" stroke="#0b1321" stroke-width="1.5" stroke-dasharray="5 6" opacity=".45" />
      <text x="660" y="138" font-size="13" fill="#0b1321" text-anchor="end" font-weight="700">
        実際の金額
      </text>
      {projects.map((p) => {
        const end = 6;
        const band = `M${p.x},${150 - p.start} C${p.x + w * 0.45},${150 - p.start * 0.45} ${p.x + w * 0.75},${150 - end} ${p.x + w},${150 - end} L${p.x + w},${150 + end} C${p.x + w * 0.75},${150 + end} ${p.x + w * 0.45},${150 + p.start * 0.45} ${p.x},${150 + p.start} Z`;
        return (
          <g>
            <path d={band} fill="#0865f5" opacity=".14" />
            <line x1={p.x} y1={150 - p.start} x2={p.x} y2={150 + p.start} stroke="#0865f5" stroke-width="3" stroke-linecap="round" />
            <text x={p.x + w / 2} y="300" font-size="14" fill="#0b1321" text-anchor="middle" font-weight="700">
              {p.label}
            </text>
          </g>
        );
      })}
      {[190, 390].map((x) => (
        <path d={`M${x + 64},289 l12,6 l-12,6 z`} fill="#a3abb8" />
      ))}
      <text x="90" y="335" font-size="13" fill="#8a95a8">
        縦の線：はじめの見積もりのずれ
      </text>
    </svg>
  );
}

const HOW = [
  {
    title: "機能ごとのやりとりの回数を覚える",
    body: "機能の大きさごとに、AIとの何回のやりとりで作れたかの実績がたまります。次のシステムでも、その回数で見積もります。",
  },
  {
    title: "1回あたりの金額と時間を覚える",
    body: "1回のやりとりにかかったAIの料金と、確かめるのにかかった時間がたまります。新しいリポジトリでも、はじめからその値を使います。",
  },
  {
    title: "あなたの作業のペースを覚える",
    body: "週に何日、1日に何時間作業するかを、あなたのアカウントで覚えます。新しいリポジトリでも、はじめからあなたのペースで「あと何日」を出します。",
  },
] as const;

export function Learn() {
  return (
    <section class="learn" aria-labelledby="learn-h">
      <div class="top">
        <div>
          <h2 id="learn-h">
            <span>使うほど、</span>
            <span>次の見積もりが</span>
            <span>当たる。</span>
          </h2>
          <p class="body">1つのシステムを作り終えても、記録はむだになりません。終わった機能の実績がたまり、次のシステムを始めたときの見積もりに使われます。DeployCast を使い続けるほど、新しいリポジトリでも、はじめから実際に近い「あといくら」「あと何日」を出せます。</p>
        </div>
        <figure>
          <NextProjectChart />
          <figcaption>図はイメージです</figcaption>
        </figure>
      </div>
      <ul class="points">
        {HOW.map((h) => (
          <li>
            <h3>{h.title}</h3>
            <p>{h.body}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
