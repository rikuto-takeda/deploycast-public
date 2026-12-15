/**
 * はじめかた：2つの手順を、それぞれの画面の見本つきで並べる。
 * 見本は画像ではなく HTML で描く。ターミナルの文言は CLI（packages/cli/src/init.ts）の実際の出力に合わせる。
 */
import { GithubMark } from "./landing-hero.tsx";

export const howCss = `
.how{max-width:1536px!important;padding:0 clamp(24px,5vw,76px) 160px!important;color:#0b1321}
.how h2{font-size:54px!important;line-height:1.18;letter-spacing:-.045em}
.how>.body{font-size:19px!important;color:#718098;margin:0 0 40px}
.how .steps{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:minmax(0,1fr) 40px minmax(0,1fr);gap:16px;align-items:stretch}
.how .step{border:1px solid #e0e7f0;border-radius:16px;padding:40px 40px 0;display:flex;flex-direction:column;overflow:hidden;min-width:0}
.how .step-head{display:grid;grid-template-columns:auto minmax(0,1fr);column-gap:28px;align-items:start}
.how .no{grid-row:1/3;font-size:44px;line-height:1;font-weight:400;letter-spacing:-.02em;padding-right:28px;border-right:1px solid #c8d1de;font-variant-numeric:tabular-nums}
.how h3{font-size:26px;line-height:1.3;letter-spacing:-.03em;margin:0 0 14px}
.how h3 span{display:inline-block}
.how .step p{font-size:16px;line-height:1.75;color:#718098;margin:0}
.how .next{align-self:center;justify-self:center;color:#8a96aa;width:28px;height:28px}
.how .shot{margin-top:32px;flex:1;display:flex;align-items:flex-end;position:relative;min-height:330px}
.how .win{border-radius:12px 12px 0 0;border:1px solid #e3e8ef;border-bottom:0;background:#fff;box-shadow:0 10px 30px rgba(15,30,60,.07);width:100%;overflow:hidden}
.how .bar{height:34px;display:flex;align-items:center;gap:7px;padding:0 14px;border-bottom:1px solid #eef1f5;background:#fafbfc}
.how .bar i{width:10px;height:10px;border-radius:50%;background:#ff5f57}.how .bar i+i{background:#febc2e}.how .bar i+i+i{background:#28c840}
.how .gh{display:grid;grid-template-columns:140px minmax(0,1fr)}
.how .gh-side{padding:20px 18px;border-right:1px solid #eef1f5;display:flex;flex-direction:column;gap:18px}
.how .gh-side span{display:flex;align-items:center;gap:10px}
.how .gh-side span::after{content:"";height:6px;border-radius:3px;background:#e6eaf0;flex:1}
.how .gh-side svg{width:26px;height:26px;color:#0b1321}
.how .gh-side em{width:22px;height:22px;border-radius:50%;background:#eef1f5}
.how .gh-main{padding:20px 24px 16px;min-width:0}
.how .gh-main b{display:block;font-size:16px;margin-bottom:4px}
.how .gh-main>small{display:block;font-size:12px;color:#718098;margin-bottom:12px}
.how .gh-btn{display:flex;align-items:center;justify-content:center;gap:8px;background:#161b22;color:#fff;border-radius:6px;height:40px;font-size:14px;font-weight:600;margin-bottom:18px}
.how .gh-btn svg{width:18px;height:18px}
.how .gh-main strong{display:block;font-size:13px;margin-bottom:8px}
.how .search{height:32px;border:1px solid #dfe4ea;border-radius:6px;font-size:12px;color:#9aa5b5;display:flex;align-items:center;padding:0 10px;margin-bottom:6px}
.how .repo{display:flex;align-items:center;gap:10px;font-size:13px;padding:8px 10px;border-radius:6px}
.how .repo.on{background:#eef5ff}
.how .repo .cb{width:16px;height:16px;border:1.5px solid #b5bfcc;border-radius:3px;flex:none;display:grid;place-items:center}
.how .repo.on .cb{background:#0865f5;border-color:#0865f5}
.how .repo.on .cb::after{content:"";width:8px;height:4px;border:2px solid #fff;border-top:0;border-right:0;transform:translate(0,-1px) rotate(-45deg)}
.how .repo span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.how .repo small{font-size:11px;color:#718098;background:#f1f3f6;border-radius:10px;padding:2px 9px}
.how .browser{position:absolute;right:-40px;top:24px;width:60%;height:300px;opacity:.75}
.how .browser .page{padding:24px;display:flex;flex-direction:column;align-items:center;gap:10px}
.how .browser .ok{width:36px;height:36px;border-radius:50%;border:2px solid #0865f5;display:grid;place-items:center;margin:18px 0 10px}
.how .browser .ok::after{content:"";width:12px;height:6px;border:2px solid #0865f5;border-top:0;border-right:0;transform:translate(0,-2px) rotate(-45deg)}
.how .browser .page i{display:block;height:6px;border-radius:3px;background:#e6eaf0;width:70%}.how .browser .page i+i{width:50%}
.how .term{position:relative;z-index:1;width:88%;background:#16191f;color:#e8ebf0;border-radius:12px 12px 0 0;box-shadow:0 16px 40px rgba(10,20,40,.25);overflow:hidden;font:15px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace}
.how .term .bar{background:#22262e;border-bottom-color:#2d323b}
.how .term pre{margin:0;padding:22px 24px 28px;font:inherit;white-space:pre-wrap}
.how .term .cmd{color:#ff9a4d;font-weight:700}
.how .term .dim{color:#8b94a3}
.how .term .done{color:#3fcf6b}
@media(max-width:1100px){.how .steps{grid-template-columns:minmax(0,1fr);gap:12px}.how .next{transform:rotate(90deg)}.how .shot{max-width:640px}}
@media(max-width:720px){.how{padding:0 16px 96px!important}.how h2{font-size:30px!important}.how>.body{font-size:15px!important;margin-bottom:28px}.how .step{padding:24px 20px 0}.how .step-head{column-gap:16px}.how .no{font-size:28px;padding-right:16px}.how h3{font-size:20px;margin-bottom:10px}.how .step p{font-size:14px}.how .shot{margin-top:24px;min-height:0}.how .gh{grid-template-columns:minmax(0,1fr)}.how .gh-side,.how .browser{display:none}.how .gh-main{padding:16px}.how .term{width:100%;font-size:12px}.how .term pre{padding:16px}}
`;

const Arrow = () => <svg class="next" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h15M13 6l6 6-6 6" /></svg>;

export function HowTo() {
  return <section class="how" id="how" aria-labelledby="how-h">
    <h2 id="how-h">はじめかた</h2>
    <p class="body">最初に1回、5分ほど設定するだけです。</p>
    <ol class="steps">
      <li class="step">
        <div class="step-head">
          <span class="no">01</span>
          <h3><span>GitHub アカウントで</span><span>ログインして、</span><span>リポジトリを選ぶ</span></h3>
          <p>利用には GitHub アカウントでのログインが必要です。ログインしたら、DeployCast に読み取りを許可するリポジトリを選びます。あとからいつでも変えられます。</p>
        </div>
        <div class="shot" aria-hidden="true">
          <div class="win">
            <div class="bar"><i /><i /><i /></div>
            <div class="gh">
              <div class="gh-side"><span><GithubMark /></span><span><em /></span><span><em /></span><span><em /></span></div>
              <div class="gh-main">
                <b>GitHubでログイン</b>
                <small>DeployCast に読み取りを許可して、リポジトリを選びます。</small>
                <div class="gh-btn"><GithubMark />GitHubでログイン</div>
                <strong>リポジトリを選択</strong>
                <div class="search">リポジトリを検索…</div>
                <div class="repo on"><i class="cb" /><span>my-team/web</span><small>非公開</small></div>
                <div class="repo"><i class="cb" /><span>my-team/api</span><small>非公開</small></div>
                <div class="repo"><i class="cb" /><span>my-team/docs</span><small>公開</small></div>
              </div>
            </div>
          </div>
        </div>
      </li>
      <li aria-hidden="true" style="display:contents"><Arrow /></li>
      <li class="step">
        <div class="step-head">
          <span class="no">02</span>
          <h3>PCで、1回だけ実行する</h3>
          <p>Claude Code を使うPCのターミナルで実行し、ブラウザで「このPCを接続」を押せば完了です。あとはいつもどおり開発するだけで記録されます。トークンの数は PC の中で数えるだけなので、Claude や ChatGPT の利用料はかかりません。</p>
        </div>
        <div class="shot" aria-hidden="true">
          <div class="win browser"><div class="bar"><i /><i /><i /></div><div class="page"><span class="ok" /><i /><i /></div></div>
          <div class="term">
            <div class="bar"><i /><i /><i /></div>
            <pre><span class="dim">$</span> <span class="cmd">npx deploycast init</span>{"\n\n"}ブラウザで次のページを開き、{"\n"}「このPCを接続」を押してください。{"\n"}<span class="dim">  確認コード：ABCD-EFGH</span>{"\n\n"}<span class="done">✓</span> 接続しました。{"\n"}  Claude Code の使用量が自動で記録されます。</pre>
          </div>
        </div>
      </li>
    </ol>
  </section>;
}
