/**
 * 送るのは、数字だけ：PC → DeployCast に何が届くかを図で示し、送るもの・読まないものを2つに分けて並べる。
 * GitHub からは、設計書などの文書・Issue・PR・コミットメッセージを読み取り、AI で機能の一覧と対応づけに使う（ADR 0011・0012）。そのことも隠さずに書く。
 */
import { GithubMark } from "./landing-hero.tsx";

export const privacyCss = `
.privacy{max-width:1536px!important;padding:0 clamp(24px,5vw,76px) 160px!important;color:#0b1321}
.privacy .top{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,600px);gap:64px;align-items:center;margin-bottom:56px}
.privacy h2{font-size:54px!important;line-height:1.18;letter-spacing:-.045em;margin:0 0 20px!important}
.privacy .top .body{font-size:19px!important;color:#718098;max-width:none!important;margin:0}
.privacy .top .body span{display:inline-block}
.privacy .flow{display:grid;grid-template-columns:minmax(0,.9fr) minmax(0,1fr) auto;align-items:center;gap:20px}
.privacy .laptop{display:flex;flex-direction:column;align-items:center}
.privacy .screen{width:100%;aspect-ratio:16/10.5;border:7px solid #46536a;border-radius:10px 10px 2px 2px;background:#f4f6f9;display:grid;place-items:center}
.privacy .screen div{width:80%;background:#fff;border-radius:6px;display:flex;align-items:center;gap:14px;padding:16px}
.privacy .screen svg{width:44px;height:44px;flex:none}
.privacy .screen p{flex:1;margin:0;display:flex;flex-direction:column;gap:8px}
.privacy .screen i{display:block;height:6px;border-radius:3px;background:#dde2ea}.privacy .screen i+i{width:75%}
.privacy .base{width:112%;height:10px;border-radius:0 0 8px 8px;background:#d4dae3}
.privacy .send{display:flex;flex-direction:column;align-items:center;gap:10px;text-align:center}
.privacy .send b{font-size:15px;background:#e8f0fe;color:#1e3a6e;border-radius:999px;padding:8px 18px;position:relative;white-space:nowrap}
.privacy .send b::after{content:"";position:absolute;left:50%;bottom:-6px;width:12px;height:12px;background:#e8f0fe;transform:translateX(-50%) rotate(45deg)}
.privacy .send svg{width:100%;height:20px;color:#3b7cf0}
.privacy .send small{font-size:12px;color:#718098}
.privacy .app{width:120px;height:120px;border:1px solid #e0e7f0;border-radius:24px;display:grid;place-items:center;background:#fff}
.privacy .app img{width:76px;height:auto}
.privacy .cols{display:grid;grid-template-columns:1fr 1fr;gap:32px;margin:0!important}
.privacy .col{border:1px solid #e0e7f0;border-radius:16px;overflow:hidden;display:flex;flex-direction:column}
.privacy .col-head{display:flex;align-items:center;gap:22px;padding:26px 32px;background:#f7f9fb;border-bottom:1px solid #e8edf3}
.privacy .ico{width:68px;height:68px;border-radius:50%;background:#e9eef5;display:grid;place-items:center;flex:none}
.privacy .ico svg{width:32px;height:32px}
.privacy h3{font-size:28px!important;margin:0 0 4px!important;padding:0!important;border:0!important;color:#0b1321!important;letter-spacing:-.02em}
.privacy .col-head p{margin:0;font-size:16px;color:#718098}
.privacy .col-body{display:grid;grid-template-columns:minmax(0,1fr) 200px;align-items:center;gap:16px;padding:28px 32px 32px;flex:1}
.privacy ul{margin:0;padding:0 0 0 1.2em!important;color:#0b1321!important}
.privacy li{margin:0 0 18px!important;font-size:17px;color:#0b1321!important}
.privacy li:last-child{margin-bottom:0!important}
.privacy li small span{display:inline-block}
.privacy li small{display:block;font-size:13px;color:#718098;margin-top:4px}
.privacy .art{position:relative;height:180px}
.privacy .art::before{content:"";position:absolute;inset:10px 0 0 10px;border-radius:50%;background:#eef2f8}
.privacy .doc{position:absolute;left:30px;top:10px;width:120px;height:150px;background:#fff;border:1px solid #dfe5ee;border-radius:10px;padding:20px 16px;display:flex;flex-direction:column;gap:14px;box-shadow:0 8px 20px rgba(15,30,60,.06)}
.privacy .doc i{display:flex;align-items:center;gap:10px}
.privacy .doc i::before{content:"";width:7px;height:7px;border-radius:50%;background:#7f8ba0}
.privacy .doc i::after{content:"";height:5px;border-radius:3px;background:#dde2ea;flex:1}
.privacy .bars{position:absolute;right:16px;bottom:8px;display:flex;align-items:flex-end;gap:7px}
.privacy .bars i{width:22px;background:#3b7cf0;border-radius:2px}
.privacy .code{position:absolute;left:30px;top:20px;width:130px;height:110px;background:#fff;border:2px solid #dfe5ee;border-radius:10px;display:grid;place-items:center;color:#5a6780;font:600 30px ui-monospace,Menlo,monospace}
.privacy .lock{position:absolute;right:22px;bottom:14px;width:52px;height:56px;color:#4a566b}
@media(max-width:1100px){.privacy .top{grid-template-columns:minmax(0,1fr);gap:40px}.privacy .flow{max-width:560px}.privacy .cols{grid-template-columns:minmax(0,1fr)}}
@media(max-width:720px){.privacy{padding:0 16px 96px!important}.privacy h2{font-size:30px!important;margin-bottom:12px!important}.privacy .top{margin-bottom:32px;gap:28px}.privacy .top .body{font-size:15px!important}.privacy .flow{gap:8px}.privacy .screen{border-width:5px}.privacy .screen div{padding:8px;gap:8px}.privacy .screen svg{width:24px;height:24px}.privacy .send b{font-size:12px;padding:6px 10px}.privacy .send small{font-size:10px}.privacy .app{width:64px;height:64px;border-radius:14px}.privacy .app img{width:40px}.privacy .col-head{padding:18px 20px;gap:14px}.privacy .ico{width:48px;height:48px}.privacy .ico svg{width:24px;height:24px}.privacy h3{font-size:20px!important}.privacy .col-head p{font-size:13px}.privacy .col-body{grid-template-columns:minmax(0,1fr);padding:20px}.privacy li{font-size:15px;margin-bottom:12px!important}.privacy .art{display:none}}
`;

const Plane = () => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M21 3 3 10.5l7 2.5 2.5 7L21 3Z M10 13l4.5-4.5" /></svg>;
const Lock = ({ cls }: { cls?: string }) => <svg class={cls} viewBox="0 0 24 26" fill="currentColor" aria-hidden="true"><path d="M7 11V7.5a5 5 0 0 1 10 0V11h-2.2V7.5a2.8 2.8 0 0 0-5.6 0V11Z" /><rect x="3" y="10" width="18" height="15" rx="3" /><circle cx="12" cy="17" r="2" fill="#fff" /></svg>;

export function Privacy() {
  return <section class="privacy" aria-labelledby="privacy-h">
    <div class="top">
      <div>
        <h2 id="privacy-h">送るのは、数字だけ。</h2>
        <p class="body"><span>あなたのPCから送るのは、</span><span>使用量などの数字だけです。</span><span>ソースコードと会話の中身は読みません。</span></p>
      </div>
      <div class="flow" aria-hidden="true">
        <div class="laptop"><div class="screen"><div><GithubMark /><p><i /><i /></p></div></div><div class="base" /></div>
        <div class="send">
          <b>数字のみ送信</b>
          <svg viewBox="0 0 200 20" preserveAspectRatio="none" fill="none" stroke="currentColor" stroke-width="3"><path d="M2 10h180" stroke-dasharray="8 7" /><path d="M182 2l16 8-16 8Z" fill="currentColor" stroke="none" /></svg>
          <small>コードや会話の中身は送信しません</small>
        </div>
        <div class="app"><img src="/brand/icon-192.png" alt="" width="192" height="192" /></div>
      </div>
    </div>
    <div class="cols">
      <div class="col">
        <div class="col-head"><span class="ico"><Plane /></span><div><h3>PCから送るもの</h3><p>AIの使い方がわかる数字だけを送ります。</p></div></div>
        <div class="col-body">
          <ul>
            <li>使ったトークンの数と、モデルの名前</li>
            <li>作業した時刻</li>
            <li>ブランチ名と、変更した行数・ファイル数</li>
          </ul>
          <div class="art" aria-hidden="true"><div class="doc"><i /><i /><i /><i /></div><div class="bars"><i style="height:34px" /><i style="height:52px" /><i style="height:78px" /></div></div>
        </div>
      </div>
      <div class="col">
        <div class="col-head"><span class="ico"><Lock /></span><div><h3>読まないもの</h3><p>ソースコードや会話の中身は読みません。</p></div></div>
        <div class="col-body">
          <ul>
            <li>ソースコード</li>
            <li>プロンプトと、AIの返答</li>
            <li>文書・Issue・PR・コミットの原文の保存<small><span>README や要件定義などの文書、Issue・PR、</span><span>コミットメッセージは、</span><span>機能の一覧と進み具合のために GitHub から読み取り、</span><span>AI で分析します。</span><span>原文は保存しません</span></small></li>
          </ul>
          <div class="art" aria-hidden="true"><div class="code">&lt;/&gt;</div><Lock cls="lock" /></div>
        </div>
      </div>
    </div>
  </section>;
}
