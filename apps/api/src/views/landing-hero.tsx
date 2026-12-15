/** トップページのファーストビュー。数値と画面は説明用の見本。 */
/**
 * 画面の見本（カード）は、幅に比例する単位 --u で寸法を書き、画面幅が変わっても全体が相似形で縮むようにする。
 * 1360px 未満では見本を出さず、真ん中の見出しだけにする（見本を下に並べ直すと構成が崩れて見えるため）。
 */
const scaled = (css: string) => css.replace(/(\d*\.?\d+)px/g, (m, n: string) => (Number(n) <= 1 ? m : `calc(${n}*var(--u))`));

const cardCss = scaled(`
.hero-float{position:absolute;z-index:2;background:#fff;border:1px solid #edf1f6;border-radius:12px;box-shadow:0 10px 30px #283b5c12;color:#101725;overflow:hidden}
.hero-float h3{font-size:14px;line-height:1.4;margin:0 0 14px}
.hero-github{width:273px;height:80px;display:flex;align-items:center;gap:13px;padding:15px}
.hero-github svg{width:39px;height:39px;flex:none}
.hero-github strong{display:block;font-size:16px;line-height:1.25}.hero-github small{font-size:12px;color:#6f7e9b}.hero-github .ok{margin-left:auto;color:#fff;background:#08b478;border-radius:50%;font-size:11px;width:20px;height:20px;display:grid;place-items:center}
.mock-project{width:420px;height:303px;display:grid;grid-template-columns:110px 1fr;font-size:11px}
.mock-project aside{border-right:1px solid #e9edf4;padding:18px 8px;color:#71809a}.mock-project aside b{display:block;color:#122342;font-size:10px;letter-spacing:.1em;margin-bottom:25px;white-space:nowrap}.mock-project aside span{display:block;padding:8px 4px;border-radius:5px;font-size:9px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.mock-project aside span:nth-child(3){background:#eaf2ff;color:#0964ec;font-weight:700}
.mock-project .inside{padding:18px 13px;min-width:0}.mock-project .mock-head{display:flex;justify-content:space-between;align-items:center;font-weight:700;font-size:13px;margin-bottom:12px}.mock-project .mock-head em{font-style:normal;background:var(--blue);color:#fff;padding:4px 10px;border-radius:4px;font-size:10px}.mock-project .tabs{display:flex;gap:10px;white-space:nowrap;color:#8b98ae;border-bottom:1px solid #e8edf5;padding-bottom:10px;font-size:10px}.mock-project .tabs b{color:var(--blue)}
.mock-project table{border-collapse:collapse;width:100%;table-layout:fixed;font-size:10px}.mock-project th,.mock-project td{padding:9px 3px;text-align:left;border-bottom:1px solid #eef1f5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.mock-project th:first-child{width:38%}.mock-project th:nth-child(2){width:26%}.mock-project th:nth-child(3){width:18%}.mock-project th:nth-child(4){width:18%}.mock-project th{color:#8a97ad;font-weight:500}.mock-project td:first-child{font-weight:700}.mock-project .meter{display:inline-block;width:26px;height:7px;background:#e8edf5;border-radius:7px;vertical-align:middle;margin-right:4px}.mock-project .meter i{display:block;height:100%;background:#4c8cff;border-radius:7px}.mock-project .green{color:#08b478;font-weight:700}
.forecast-card{width:420px;height:224px;padding:18px 20px}.forecast-card .window{display:flex;gap:5px}.forecast-card .window i{width:7px;height:7px;background:#e6ebf3;border-radius:50%}.forecast-card .window i:nth-child(2){background:#c7e9d7}.forecast-card .window i:nth-child(3){background:#dce5f5}.forecast-card .select{float:right;border:1px solid #e6ebf3;border-radius:6px;padding:5px 12px;font-size:11px;margin-top:-13px;white-space:nowrap}.forecast-card .forecast-grid{position:relative;min-height:142px;margin-top:24px}.forecast-card .forecast-grid>div{position:relative;z-index:1;width:50%}.forecast-card strong{font-size:15px;white-space:nowrap}.forecast-card .big{font-size:30px;font-weight:800;letter-spacing:-.05em;line-height:1.1;margin-top:12px;white-space:nowrap}.forecast-card .big small{font-size:12px;letter-spacing:0}.forecast-card p{font-size:11px;font-weight:700;margin:10px 0;white-space:nowrap}.forecast-card svg.chart{position:absolute;right:0;bottom:0;width:48%;height:120px;overflow:hidden}
.model-cost{width:400px;padding:17px 18px 12px}.model-cost h3{margin-bottom:7px}.model-cost .model-row{display:grid;grid-template-columns:24px minmax(0,1fr) 82px 46px;align-items:center;gap:10px;font-size:10px;padding:5px 0;color:#61708b}.model-cost .model-row span:nth-child(2){white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.model-cost .model-row b{text-align:right;font-size:11px;color:#16243d}.model-cost .model-row .logo{font-size:17px;line-height:24px;text-align:center;color:#07152d}.model-cost .model-row:first-of-type .logo{background:#ffe0c7;border-radius:5px;color:#151b22;font-size:12px;font-weight:800}.model-cost .bar{height:11px;background:#e9eef7;border-radius:8px;overflow:hidden}.model-cost .bar i{display:block;height:100%;border-radius:8px;background:var(--c);width:var(--w)}
.terminal{left:50%;transform:translateX(-50%);width:515px;height:234px;background:#151b23;color:#dbe8f3;border:3px solid #303b49;border-radius:13px;box-shadow:0 14px 25px #10172630;font:11px/1.5 ui-monospace,SFMono-Regular,monospace}.terminal .title{height:33px;border-bottom:1px solid #303a47;padding:8px 12px;font-size:10px;white-space:nowrap}.terminal .lights{color:#ff5c60;letter-spacing:2px}.terminal .query{font-size:12px;padding:14px 16px;border-bottom:1px solid #303a47;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.terminal .query b{color:#38d6a2}.terminal .commands{padding:8px 20px;color:#aab7c7}.terminal .commands div{padding:3px 0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.terminal .commands span{display:inline-block;width:90px;margin-right:8px;color:#e1ecff}
.agent-icons{position:absolute;z-index:5;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:7px}
.agent-icons span{width:39px;height:39px;display:grid;place-items:center;background:#fff;border:1px solid #e5eaf2;border-radius:9px;box-shadow:0 5px 12px #14233d24;color:#111827}
.agent-icons svg{width:27px;height:27px}.agent-icons .agent-claude{color:#d97757}.agent-icons .agent-codex{background:#0b0d12;border-color:#0b0d12;color:#fff}
.hero-links path{fill:none;stroke:#2d58ff;stroke-width:1.7px}.hero-links path.orange{stroke:#ff7c18}.hero-links path.purple{stroke:#9446ff}
.sticky-note{position:absolute;z-index:4;padding:17px 18px;font-size:15px;font-weight:700;line-height:1.55;box-shadow:0 5px 12px #2a3b5f1a;white-space:nowrap}.sticky-note.orange{background:#ffe3bd;color:#f45122;transform:rotate(-9deg)}.sticky-note.blue{background:#e7efff;color:#1465f7;transform:rotate(9deg)}
`);

/** 広い画面：1600 × 870 単位の画面に、見出しも含めて置く */
const wideCss = scaled(`
.hero-board{position:absolute;inset:0}
.hero-copy{position:absolute;left:50%;top:145px;transform:translateX(-50%);width:600px}
.hero-github{left:64px;top:105px}
.mock-project{left:48px;top:340px}
.forecast-card{right:48px;top:160px}
.model-cost{right:48px;top:470px}
.agent-icons{top:553px}
.terminal{top:590px}
.sticky-note.orange{right:448px;top:35px}
.sticky-note.blue{right:48px;top:35px}
`);

export const heroCss = `
.lp{--brand:#f45224;--blue:#1167fa;--ink:#080d1a;--soft:#63708b;color:var(--ink)}
.lp .hero-scene{position:relative;max-width:none;padding:0 !important;overflow:hidden;container-type:inline-size;background-color:#fbfdff;background-image:radial-gradient(#dfe7f1 .7px,transparent .7px);background-size:23px 23px}
.hero-scene:before{content:"";position:absolute;inset:13% 17% 0;background:radial-gradient(ellipse at 48% 72%,#ffece6 0,transparent 44%),radial-gradient(ellipse at 74% 52%,#edf3ff 0,transparent 45%);pointer-events:none}
.hero-copy{position:relative;z-index:3;text-align:center}
.hero-copy h1{line-height:1.28;letter-spacing:-.065em;margin:0 0 16px;font-weight:800;white-space:nowrap}
.hero-copy h1 span{color:var(--brand)}
.hero-copy p{color:#64718c;font-size:15px;line-height:1.75;max-width:510px;margin:0 auto 27px}
.hero-copy .hero-login{display:inline-flex;align-items:center;gap:15px;background:#fff;border:1px solid #d7e1f2;border-radius:10px;padding:11px 24px;color:var(--ink);text-decoration:none;font-weight:700;box-shadow:0 5px 13px #1e4b9b1b;white-space:nowrap}
.hero-copy .hero-login svg{width:28px;height:28px}
.hero-copy .hero-login .arr{font-size:26px;font-weight:400;margin-left:8px;line-height:1}
.hero-copy .or{display:block;color:#9ba6b8;font-size:12px;margin:12px 0 3px}
.hero-copy .tour{color:#1b2740;font-size:13px;text-underline-offset:3px}
.hero-links{position:absolute;inset:0;z-index:1;pointer-events:none;width:100%;height:100%}
.lp .features{display:none}
${cardCss}
@media(min-width:1360px){
  .hero-scene{--u:calc(min(100cqw,1840px)/1600);height:calc(870*var(--u))}
  .hero-copy h1{font-size:max(40px,calc(56*var(--u)))}
  ${wideCss}
}
@media(max-width:1359px){
  .lp .hero-scene{padding:0 24px !important}
  .hero-copy{padding:120px 0 136px}
  .hero-copy h1{font-size:clamp(40px,5.4vw,56px)}
  .hero-board,.hero-links{display:none}
}
@media(max-width:599px){
  .lp .hero-scene{padding:0 16px !important}
  .hero-copy{padding:72px 0 88px}
  .hero-copy h1{font-size:clamp(30px,8.6vw,40px)}
  .hero-copy p{font-size:14px}
}
`;

export const GithubMark = () => <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .9a11.1 11.1 0 0 0-3.51 21.63c.56.1.76-.24.76-.54v-2.1c-3.1.67-3.76-1.32-3.76-1.32-.5-1.27-1.23-1.6-1.23-1.6-1.01-.69.08-.67.08-.67 1.12.08 1.71 1.15 1.71 1.15 1 .1.78 1.75 3.22 1.21.1-.72.39-1.21.71-1.49-2.47-.28-5.07-1.24-5.07-5.49 0-1.21.43-2.2 1.14-2.98-.12-.28-.49-1.41.11-2.94 0 0 .93-.3 3.05 1.14A10.62 10.62 0 0 1 12 6.45c.94 0 1.87.13 2.75.37 2.12-1.44 3.05-1.14 3.05-1.14.6 1.53.23 2.66.11 2.94.71.78 1.14 1.77 1.14 2.98 0 4.26-2.6 5.21-5.08 5.48.4.35.76 1.03.76 2.08v2.83c0 .3.2.65.77.54A11.1 11.1 0 0 0 12 .9Z" /></svg>;

/** つなげる AI エージェント。各社のロゴは使わず、それぞれを思わせる形で描く */
function AgentIcons(){return <div class="agent-icons" aria-hidden="true"><span class="agent-claude" title="Claude"><svg viewBox="0 0 32 32" fill="currentColor"><rect x="14.6" y="2" width="2.8" height="12" rx="1.4" transform="rotate(0 16 16)"/><rect x="14.6" y="2" width="2.8" height="12" rx="1.4" transform="rotate(30 16 16)"/><rect x="14.6" y="2" width="2.8" height="12" rx="1.4" transform="rotate(60 16 16)"/><rect x="14.6" y="2" width="2.8" height="12" rx="1.4" transform="rotate(90 16 16)"/><rect x="14.6" y="2" width="2.8" height="12" rx="1.4" transform="rotate(120 16 16)"/><rect x="14.6" y="2" width="2.8" height="12" rx="1.4" transform="rotate(150 16 16)"/><rect x="14.6" y="2" width="2.8" height="12" rx="1.4" transform="rotate(180 16 16)"/><rect x="14.6" y="2" width="2.8" height="12" rx="1.4" transform="rotate(210 16 16)"/><rect x="14.6" y="2" width="2.8" height="12" rx="1.4" transform="rotate(240 16 16)"/><rect x="14.6" y="2" width="2.8" height="12" rx="1.4" transform="rotate(270 16 16)"/><rect x="14.6" y="2" width="2.8" height="12" rx="1.4" transform="rotate(300 16 16)"/><rect x="14.6" y="2" width="2.8" height="12" rx="1.4" transform="rotate(330 16 16)"/></svg></span><span class="agent-codex" title="Codex"><svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l5 5-5 5M17 22h7"/></svg></span><span class="agent-gemini" title="Gemini"><svg viewBox="0 0 32 32"><defs><linearGradient id="gem-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4b8cf7"/><stop offset="1" stop-color="#9b6cf0"/></linearGradient></defs><path fill="url(#gem-g)" d="M16 1.5c1.6 8.9 5.6 12.9 14.5 14.5-8.9 1.6-12.9 5.6-14.5 14.5C14.4 21.6 10.4 17.6 1.5 16 10.4 14.4 14.4 10.4 16 1.5Z"/></svg></span></div>}

function MiniChart(){return <svg class="chart" viewBox="0 0 230 115" aria-hidden="true"><path d="M8 100H210M8 65H210M8 30H210" stroke="#e6ecf5" stroke-width="1"/><path d="M8 100 32 83 56 73 80 65 104 56 128 48 152 40 176 31 202 12" fill="none" stroke="#fb791c" stroke-width="2"/><path d="M8 100 32 88 56 80 80 71 104 62 128 55 152 47 176 42 202 38" fill="none" stroke="#176ffa" stroke-width="2"/><path d="M8 100 32 94 56 90 80 87 104 82 128 76 152 69 176 62 202 57" fill="none" stroke="#a678f6" stroke-width="2"/>{[[8,100],[56,73],[104,56],[152,40],[202,12]].map(([x,y])=><circle cx={x} cy={y} r="3.5" fill="#fb791c"/>)}<text x="8" y="113" font-size="9" fill="#8997ad">10/1</text><text x="175" y="113" font-size="9" fill="#8997ad">11/9</text></svg>}

export function LandingHero({loginPath,dashboardPath,loggedIn}:{loginPath:string;dashboardPath:string;loggedIn:boolean}){
  return <section class="hero-scene" aria-labelledby="hero-h">
    <svg class="hero-links" viewBox="0 0 1600 870" preserveAspectRatio="none" aria-hidden="true"><path d="M337 145 C425 145 430 250 405 345"/><path d="M468 625 C505 635 500 750 543 770"/><path d="M1057 690 C1130 680 1100 560 1190 555" class="purple"/><path d="M1150 95 C1225 92 1245 110 1250 165" class="orange"/><path d="M1450 100 C1405 108 1392 135 1398 170"/></svg>
    <div class="hero-copy"><h1 id="hero-h">AI開発、<br/><span>あといくら</span>で終わる？</h1><p>GitHub と Claude Code をつなぐだけ。AIに使った金額と進み具合を自動で記録して、終わるまでの金額と日数を見せます。</p><a class="hero-login" href={loggedIn?dashboardPath:loginPath}><GithubMark/>{loggedIn?"ダッシュボードを開く":"GitHubでログイン"}<span class="arr" aria-hidden="true">→</span></a><span class="or">または</span><a class="tour" href="#how">はじめかたを見る →</a></div>
    <div class="hero-board">
    <div class="hero-float hero-github"><GithubMark/><div><strong>GitHub</strong><small>リポジトリを連携</small></div><span class="ok">✓</span></div>
    <div class="hero-float mock-project" aria-hidden="true"><aside><b>◢ DEPLOYCAST</b><span>⌂ ダッシュボード</span><span>▣ プロジェクト</span><span>▥ コスト分析</span><span>⚙ 設定</span></aside><div class="inside"><div class="mock-head">プロジェクト <em>新規作成</em></div><div class="tabs"><b>すべて</b><span>進行中</span><span>完了</span><span>アーカイブ</span></div><table><thead><tr><th>名前</th><th>進捗</th><th>総コスト</th><th>終了予測</th></tr></thead><tbody>{[["AIマッチング機能",58,"$26.4","10日後"],["要件定義Bot",32,"$12.1","18日後"],["ダッシュボードUI",76,"$31.2","3日後"],["API開発",45,"$18.6","12日後"]].map(([name,pct,cost,days])=><tr><td>{name}</td><td><span class="meter"><i style={`width:${pct}%`}/></span>{pct}%</td><td>{cost}</td><td class="green">{days}</td></tr>)}</tbody></table></div></div>
    <div class="hero-float forecast-card" aria-hidden="true"><div class="window"><i/><i/><i/></div><span class="select">AIマッチング機能 ﹀</span><div class="forecast-grid"><div><strong>このペースだと</strong><div class="big"><small>あと約 </small>$26</div><p>◷ 10日で終わりそうです</p></div><MiniChart/></div></div>
    <div class="hero-float model-cost" aria-hidden="true"><h3>モデルごとの使用コスト</h3>{[["AI","Sonnet 5.5","$18.2","62%","#ff8225"],["◎","Opus 5.5","$12.1","21%","#1167fa"],["✦","Haiku 4.5","$6.3","11%","#a779f4"],["☾","その他","$2.1","7%","#a4afc5"]].map(([mark,name,price,pct,color])=><div class="model-row"><span class="logo">{mark}</span><span>{name}</span><span class="bar" style={`--c:${color};--w:${pct}`}><i/></span><b>{price}</b></div>)}</div>
    <AgentIcons/>
    <div class="hero-float terminal" aria-hidden="true"><div class="title"><span class="lights">●●●</span>　deploycast</div><div class="query">＋ <b>プロジェクト</b>について質問する、またはコマンドを入力...</div><div class="commands"><div><span>› estimate</span> このプロジェクトの見積もりを出す</div><div><span>› cost</span> 現在のコストを確認</div><div><span>› timeline</span> 完了までのスケジュールを予測</div><div><span>› optimize</span> コストを削減する方法を提案</div></div></div>
    <div class="sticky-note orange">あといくらで<br/>終わる？</div><div class="sticky-note blue">このペースで<br/>完成できる？</div>
    </div>
  </section>
}
