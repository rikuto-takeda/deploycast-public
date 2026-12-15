/**
 * リポジトリごとの画面：概要・タスク・モデル（docs/plans/phase-2.md）。
 * 「1セクション1メッセージ」。カードで囲まず、文字の大きさ・余白・細い罫線で区切る（UIガイド）。
 */
import type { Child } from "hono/jsx";
import { SUBSCRIPTION_LABEL } from "@deploycast/shared";
import type { DashboardData, ModelRow, TaskRow } from "../domain/dashboard-types.ts";
import { daysPerWeek } from "../domain/pace.ts";
import type { Savings } from "../domain/savings.ts";
import { duration, jpDate, jpDay, type MoneyFormat, modelLabel, percent } from "./format.ts";
import { COPY_SCRIPT } from "./account-pages.tsx";

export const pageCss = `
.page{max-width:1040px;margin:0 auto;padding:48px 24px 160px}
.meta{color:var(--muted);font-size:14px;margin:0 0 20px}
.page > h1.title{font-size:40px;line-height:1.3;margin:0 0 8px;letter-spacing:-.01em}
.page > .lead{margin:0 0 64px;color:var(--muted)}
.outlook{margin:0 0 144px}
.outlook .lead-in{font-size:24px;font-weight:700;margin:0 0 8px}
.outlook h1{font-size:44px;line-height:1.3;margin:0 0 32px;letter-spacing:-.02em}
.outlook .nw{white-space:nowrap}
.outlook h1 .num{font-size:96px;line-height:1.1;letter-spacing:-.04em;margin:0 .04em}
.outlook .sub{font-size:18px;margin:0 0 8px}
.outlook .wait{font-size:40px}
.outlook .note{font-size:14px;color:var(--muted);margin:16px 0 0;max-width:40em}
.due-form{margin:24px 0 0;font-size:14px}
.due-form summary{cursor:pointer;color:var(--muted);text-decoration:underline;text-underline-offset:3px;width:max-content}
.due-form form{display:flex;flex-wrap:wrap;align-items:end;gap:12px;margin:16px 0 8px}
.due-form label{display:flex;flex-direction:column;gap:4px}
.due-form input[type=date]{font:inherit;font-size:16px;padding:8px 10px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:inherit;min-height:44px}
.due-form button{font:inherit;min-height:44px;padding:0 18px}
.due-form button.link{background:none;border:0;color:var(--muted);text-decoration:underline;padding:0 4px}
.due-form .hint{color:var(--muted);margin:0;max-width:40em}
.spent{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:64px;align-items:end;margin:0 0 120px;padding-top:48px;border-top:1px solid var(--line)}
.spent .big{font-size:64px;font-weight:700;line-height:1;letter-spacing:-.03em;margin:0 0 12px}
.bar{height:6px;background:var(--line);border-radius:3px;overflow:hidden;margin:12px 0 16px}
.bar span{display:block;height:100%;background:var(--action)}
.notes{margin:24px 0 0;padding:0;list-style:none;color:var(--muted);font-size:14px}
.notes li{margin:4px 0}
.savings{margin:-56px 0 120px}
.savings h2{font-size:24px;line-height:1.5;margin:0 0 8px;font-weight:700}
.savings h2 .num{font-size:48px;letter-spacing:-.03em;margin:0 .1em;font-variant-numeric:tabular-nums}
.savings p{margin:0;color:var(--muted);font-size:14px;max-width:44em}
.next h2{font-size:22px;margin:0 0 16px}
.next ol{list-style:none;margin:0;padding:0}
.next li{padding:12px 0;border-bottom:1px solid var(--line);display:flex;justify-content:space-between;gap:16px}
.next li a{color:var(--text);text-decoration:none}
.next .more{display:inline-block;margin-top:16px}
.counts{display:flex;flex-wrap:wrap;gap:8px 32px;margin:0 0 24px;font-size:15px;color:var(--muted)}
.counts b{color:var(--text);font-size:18px;margin-left:6px;font-variant-numeric:tabular-nums}

/* ダッシュボード（概要・タスク。2026-10-10 のデザイン見本）。白い地のまま、細い枠の面で数字のまとまりごとに分ける */
.page.dash{max-width:1180px;padding-top:28px}
.dash .crumb{display:flex;justify-content:space-between;align-items:center;gap:16px;margin:0 0 20px;font-size:14px;color:var(--muted)}
.dash .crumb p{margin:0;display:flex;align-items:center;gap:10px;min-width:0}
.dash .crumb b{color:var(--text);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dash .crumb .sep{color:#a3abb8}
.dash > h1.title{font-size:36px;margin:0 0 8px}
.dash > .lead{margin:0 0 28px}
.dash .panel,.dash .hero,.dash .stat,.dash .tablecard,.dash .breakdown{background:#fff;border:1px solid #e6eaf0;border-radius:14px}
/* 見込みの枠 */
.dash .hero{display:grid;grid-template-columns:minmax(0,1fr) 300px;align-items:center;gap:24px;padding:40px 40px 36px 48px;background:linear-gradient(120deg,#f4f8ff 0%,#eaf2fe 100%);border-color:#e1eaf7;margin:0 0 20px;overflow:hidden}
.dash .hero .outlook{margin:0}
.dash .hero .lead-in{font-size:18px;margin:0 0 4px}
.dash .hero h1{font-size:40px;line-height:1.35;margin:0 0 20px}
.dash .hero h1 .num{font-size:72px}
.dash .hero .sub{font-size:16px;margin:0 0 4px}
.dash .hero .wait{font-size:32px}
.dash .hero-art{width:100%;height:auto;display:block}
/* 3つ・4つの小さな数字 */
.dash .stat3,.dash .stat4{display:grid;gap:16px;margin:0 0 20px}
.dash .stat3{grid-template-columns:repeat(3,minmax(0,1fr))}
.dash .stat4{grid-template-columns:repeat(3,minmax(0,1fr)) minmax(0,1.4fr);margin-bottom:28px}
.dash .stat{display:grid;grid-template-columns:auto minmax(0,1fr);gap:4px 16px;align-content:start;padding:22px 24px}
.dash .stat .k{margin:2px 0 4px;font-size:14px;color:var(--muted)}
.dash .stat .v{margin:0;font-size:28px;font-weight:700;line-height:1.2;letter-spacing:-.01em;font-variant-numeric:tabular-nums}
.dash .stat .v small{font-size:14px;font-weight:400;color:var(--muted);margin-left:4px}
.dash .stat .s{margin:6px 0 0;font-size:13px;color:var(--muted)}
.dash .stat .meter{grid-column:1 / -1;margin-top:14px}
.dash .stat.whole{display:block}
.dash .stat.whole .track{margin-top:14px}
.dash .ico{display:inline-flex;align-items:center;justify-content:center;width:48px;height:48px;border-radius:50%;flex:none}
.dash .ico svg{width:24px;height:24px}
.dash .ico-money{background:#fff1e7;color:#e8762c}
.dash .ico-calendar,.dash .ico-doing{background:#e8f1fe;color:#1a66d9}
.dash .ico-pace,.dash .ico-todo{background:#eff1f4;color:#4d5563}
.dash .ico-done{background:#e5f6ee;color:#14915f}
.dash .meter{display:flex;align-items:center;gap:12px}
.dash .meter .track{flex:1}
.dash .meter .pct{font-size:13px;color:var(--muted);font-variant-numeric:tabular-nums;min-width:3em;text-align:right}
.dash .track{height:8px;border-radius:4px;background:#e9edf2;overflow:hidden}
.dash .track span{display:block;height:100%;border-radius:4px;background:#1a66d9}
.dash .track.orange span{background:#f08a3e}
/* お知らせ（記録が少ないときの前提） */
.dash .info{display:flex;gap:12px;align-items:flex-start;margin:0 0 16px;padding:14px 20px;border-radius:10px;background:#eef4fd;color:#334155;font-size:14px;line-height:1.7}
.dash .info svg{width:20px;height:20px;flex:none;color:#1a66d9;margin-top:2px}
.dash .due-form{margin:0 0 28px}
/* コストと進み具合の内訳 */
.dash .breakdown{padding:28px 32px;margin:0 0 20px}
.dash .bd-head{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.3fr);gap:24px;align-items:end;margin:0 0 24px}
.dash .bd-head h2{font-size:20px;margin:0}
.dash .bd-progress p{margin:0 0 10px;font-size:15px}
.dash .bd-progress strong{font-size:20px}
.dash .bd-counts{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));margin:0}
.dash .bd-counts div{padding:4px 24px;border-left:1px solid #e6eaf0}
.dash .bd-counts div:first-child{border-left:0;padding-left:0}
.dash .bd-counts dt{font-size:14px;color:var(--muted);margin:0 0 6px}
.dash .bd-counts dd{margin:0;font-size:34px;font-weight:700;font-variant-numeric:tabular-nums;line-height:1.1}
.dash .bd-counts dd small{font-size:14px;font-weight:600;margin-left:4px}
.dash .breakdown .notes{margin:20px 0 0}
.dash .breakdown .notes:empty{display:none}
.dash .savings,.dash .team,.dash .next{background:#fff;border:1px solid #e6eaf0;border-radius:14px;padding:28px 32px;margin:0 0 20px;max-width:none}
.dash .savings h2{font-size:20px}
.dash .savings h2 .num{font-size:40px}
.dash .next h2{font-size:20px}
.dash .next li:last-child{border-bottom:0}
.dash .share-link{margin:40px 0 0}
.dash .footnote{margin-top:72px}
/* タスクの表 */
.dash .toolbar{display:flex;flex-wrap:wrap;align-items:center;gap:12px;margin:0 0 16px}
.dash .taskboard:not(.js) .toolbar{display:none}
.dash .tabs{display:flex;gap:4px;padding:4px;background:#fff;border:1px solid #e6eaf0;border-radius:12px;margin-right:auto}
.dash .tabs button{display:inline-flex;align-items:center;gap:8px;background:none;color:var(--muted);font-weight:600;font-size:14px;padding:8px 14px;min-height:40px;border-radius:9px;width:auto}
.dash .tabs button:hover{color:var(--text);background:var(--hover)}
.dash .tabs button[aria-pressed="true"]{background:#e8f1fe;color:#1a66d9}
.dash .tabs .cnt{font-size:12px;min-width:22px;padding:1px 6px;border-radius:10px;background:#eceff3;color:var(--muted);text-align:center;font-variant-numeric:tabular-nums}
.dash .tabs button[aria-pressed="true"] .cnt{background:#1a66d9;color:#fff}
.dash .search{display:flex;align-items:center;gap:8px;height:44px;padding:0 14px;background:#fff;border:1px solid #e6eaf0;border-radius:10px;width:min(340px,100%)}
.dash .search svg{width:18px;height:18px;color:var(--muted);flex:none}
.dash .search input{border:0;outline:0;background:none;font:inherit;font-size:14px;width:100%;color:var(--text)}
.dash .search:focus-within{outline:3px solid var(--action);outline-offset:1px}
.dash .toolbar select{height:44px;padding:0 12px;border:1px solid #e6eaf0;border-radius:10px;background:#fff;font:inherit;font-size:14px;color:var(--text)}
.dash .tablecard{padding:4px 12px 8px}
table.tasks{font-variant-numeric:tabular-nums;table-layout:fixed;font-size:14px}
table.tasks th{padding:14px 12px 10px;border-bottom:1px solid #e6eaf0}
table.tasks td{padding:14px 12px;vertical-align:middle;border-bottom:1px solid #eef1f5}
table.tasks tbody tr:last-child td{border-bottom:0}
table.tasks tbody tr:hover td{background:#f7f9fc}
table.tasks .c-no{width:3em;color:var(--muted)}
table.tasks .c-sel{width:2.75em;padding-right:0}
table.tasks .c-sel input,.bulkbar input[type=checkbox]{width:18px;height:18px;accent-color:var(--action);cursor:pointer;vertical-align:middle}
.dash .bulkbar{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;margin:0 0 12px}
.dash .bulkbar .all{display:flex;align-items:center;gap:10px;min-height:44px;margin-right:auto;font-size:14px;cursor:pointer}
.dash .bulkbar button{min-height:40px;padding:0 16px;font-size:14px}
.dash .bulkbar button.secondary{background:#fff;color:var(--text);border:1px solid #e6eaf0}
.dash .bulkbar button:disabled{opacity:.45;cursor:not-allowed}
.dash .bulkbar .saved{flex-basis:100%;margin:0;font-size:14px;color:var(--muted)}
table.tasks .c-cost{width:11em}
table.tasks .c-time{width:7em;white-space:nowrap}
table.tasks .c-model{width:9.5em}
table.tasks .c-state{width:7.5em}
table.tasks .c-upd{width:11em;font-size:14px}
table.tasks .c-act{width:3.5em;text-align:right}
table.tasks td.task .t{display:block;font-weight:700;font-size:15px}
table.tasks td.task .desc{display:block;margin-top:2px;font-size:13px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
table.tasks tr.done td.task .t{font-weight:600}
table.tasks .none{color:#a3abb8}
table.tasks .costbar{display:flex;align-items:center;gap:10px}
table.tasks .costbar .track{flex:1;height:6px;min-width:32px}
table.tasks .costbar .n{font-size:14px;min-width:4.5em;text-align:right}
table.tasks .c-upd small{display:block;font-size:12px;color:var(--muted);margin-top:2px}
.dash .chip{display:inline-block;max-width:100%;padding:3px 10px;border-radius:7px;background:#f0f2f5;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;vertical-align:middle}
/* 状態：色の点と文字の札。色だけに頼らず、文字でも分かる */
.st{display:inline-flex;align-items:center;gap:8px;font-size:14px;white-space:nowrap}
.st::before{content:"";width:8px;height:8px;border-radius:50%;background:var(--line);box-shadow:inset 0 0 0 1px var(--muted);flex:none}
.st.doing::before{background:var(--action);box-shadow:none}
.st.candidate::before{background:var(--bg);box-shadow:inset 0 0 0 2px var(--action)}
.st.done::before{background:var(--s3);box-shadow:none}
.dash .st{gap:6px;padding:4px 10px;border-radius:8px;font-weight:600;font-size:13px;background:#f0f2f5;color:#4d5563}
.dash .st::before{box-shadow:none;background:#8a93a2}
.dash .st.doing{background:#e8f1fe;color:#1a66d9}
.dash .st.doing::before{background:#1a66d9}
.dash .st.candidate{background:#fff;color:#1a66d9;box-shadow:inset 0 0 0 1px #9cc0f5}
.dash .st.candidate::before{background:#fff;box-shadow:inset 0 0 0 2px #1a66d9}
.dash .st.done{background:#e5f6ee;color:#0f7a50}
.dash .st.done::before{background:#14915f}
.dash .rowmenu{position:relative;display:inline-block;margin:0}
.dash .rowmenu summary{list-style:none;display:inline-flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:8px;color:var(--muted);cursor:pointer}
.dash .rowmenu summary::-webkit-details-marker{display:none}
.dash .rowmenu summary:hover,.dash .rowmenu[open] summary{background:var(--hover);color:var(--text)}
.dash .rowmenu summary svg{width:20px;height:20px}
.dash .rowmenu .menu{position:absolute;right:0;top:40px;z-index:5;min-width:180px;padding:6px;background:#fff;border:1px solid #e6eaf0;border-radius:10px;box-shadow:0 8px 24px rgba(16,24,40,.12);text-align:left}
.dash .rowmenu .fix{display:flex;flex-direction:column;gap:0}
.dash .rowmenu .fix button{display:block;width:100%;text-align:left;padding:10px 12px;border-radius:6px;font-size:14px;color:var(--text);min-height:40px}
.dash .rowmenu .fix button:hover,.dash .rowmenu .fix button:focus-visible{background:var(--hover);text-decoration:none;color:var(--text)}
.dash .empty-row{margin:0;padding:32px 12px;text-align:center;color:var(--muted)}
.vh{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@media (max-width:1100px){
  .dash .hero{grid-template-columns:minmax(0,1fr) 200px;padding:32px}
  .dash .hero h1{font-size:32px}
  .dash .hero h1 .num{font-size:56px}
  .dash .stat4{grid-template-columns:repeat(3,minmax(0,1fr))}
  .dash .stat4 .whole{grid-column:1 / -1}
  table.tasks .c-upd{display:none}
}
@media (max-width:720px){
  .page.dash{padding-top:20px}
  .dash > h1.title{font-size:28px}
  .dash .hero{grid-template-columns:1fr;padding:24px 20px}
  .dash .hero-art{display:none}
  .dash .hero .lead-in{font-size:15px}
  .dash .hero h1{font-size:24px}
  .dash .hero h1 .num{font-size:44px}
  .dash .hero .sub{font-size:14px}
  /* スマホでは、数字の面を横に並べず、1枚ずつ詰めて並べる */
  .dash .stat3{grid-template-columns:1fr;gap:10px}
  .dash .stat{padding:16px 18px}
  .dash .stat .v{font-size:24px}
  .dash .ico{width:40px;height:40px}
  .dash .stat4{grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
  .dash .stat4 .stat:not(.whole){display:block;padding:14px}
  .dash .stat4 .stat:not(.whole) .ico{display:none}
  .dash .breakdown{padding:20px;margin-bottom:20px}
  .dash .savings,.dash .team,.dash .next{padding:20px}
  .dash .savings h2{font-size:17px}
  .dash .savings h2 .num{font-size:32px}
  .dash .bd-head{grid-template-columns:1fr;gap:12px}
  .dash .bd-counts{grid-template-columns:repeat(2,minmax(0,1fr));gap:16px 0}
  .dash .bd-counts div:nth-child(3){border-left:0;padding-left:0}
  .dash .bd-counts dd{font-size:28px}
  .dash .tabs{width:100%;overflow-x:auto;margin-right:0}
  .dash .tabs button{flex:1;justify-content:center;padding:8px 6px}
  .dash .search{width:100%}
  .dash .toolbar select{width:100%}
  /* スマホでは表をやめて、1件を「機能名と状態」「説明」「金額・時間・モデル・更新」の並びにする */
  table.tasks,table.tasks tbody{display:block;width:100%}
  table.tasks thead{display:none}
  table.tasks{table-layout:auto}
  table.tasks tr{display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:start;gap:4px 8px;padding:14px 4px;border-bottom:1px solid #eef1f5}
  table.tasks tr[hidden]{display:none}
  table.tasks tbody tr:last-child{border-bottom:0}
  table.tasks td{display:none;border:0;padding:0;background:none !important}
  table.tasks td.task{display:block;grid-column:1}
  table.tasks td.task .desc{white-space:normal}
  table.tasks td.c-state{display:block;grid-column:2;grid-row:1;width:auto}
  table.tasks td.c-act{display:block;grid-column:3;grid-row:1;width:auto}
  table.tasks td.m{display:block !important;grid-column:1 / -1;font-size:13px;color:var(--muted)}
  table.tasks.selectable tr{grid-template-columns:auto minmax(0,1fr) auto auto}
  table.tasks.selectable td.c-sel{display:block;grid-column:1;grid-row:1;width:auto;padding-top:2px}
  table.tasks.selectable td.task{grid-column:2}
  table.tasks.selectable td.c-state{grid-column:3}
  table.tasks.selectable td.c-act{grid-column:4}
  .dash .bulkbar .all{flex-basis:100%}
}
.fix{margin:0;display:inline-flex;flex-wrap:wrap;gap:2px 12px}
.fix button{background:none;border:0;padding:2px 0;min-height:0;font:inherit;font-size:12px;font-weight:400;color:var(--muted);cursor:pointer;width:auto}
.fix button:hover,.fix button:focus-visible{color:var(--action);text-decoration:underline}
.page .excluded{margin-top:72px}
.team{margin:0 0 120px;max-width:44em}
.team h2{font-size:22px;margin:0 0 8px}
.team .who{list-style:none;margin:16px 0 24px;padding:0;display:flex;flex-wrap:wrap;gap:4px 20px;font-weight:600}
.team .invite{margin-top:12px}
.team .invite code{font-family:inherit;font-size:14px;line-height:1.7;white-space:pre-wrap}
.unlinked{margin-top:32px}
table{width:100%;border-collapse:collapse}
th{font-size:13px;font-weight:400;color:var(--muted);text-align:left;padding:12px 16px 8px 0}
td{padding:14px 16px 14px 0;border-bottom:1px solid var(--line);vertical-align:top}
td.n,th.n{text-align:right}
td.task{overflow-wrap:anywhere}
.task a{color:var(--text);text-decoration:none}
.task a:hover{text-decoration:underline}
.task .no{color:var(--muted);margin-right:8px}
.sm{font-size:13px;color:var(--muted)}
.page details{margin-top:24px}
.page summary{cursor:pointer;color:var(--muted);font-size:14px}
.share{display:flex;gap:2px;height:10px;margin:0 0 32px}
.share span{display:block;height:100%}
.share span:first-child{border-radius:4px 0 0 4px}.share span:last-child{border-radius:0 4px 4px 0}
table.models-table{font-variant-numeric:tabular-nums}
.key{display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:10px;vertical-align:baseline}
.share-link{margin:96px 0 0}
.compare{margin-top:96px;padding-top:48px;border-top:1px solid var(--line)}
.compare h2{font-size:24px;margin:0 0 8px}
.compare > .sm{margin:0 0 24px;max-width:44em}
.compare .crowd{margin:32px 0 0}
.footnote{margin-top:120px;color:var(--muted);font-size:13px;max-width:44em}
td.m{display:none}
@media (max-width:720px){
  .page{padding:32px 16px 96px}
  .page > h1.title{font-size:30px}
  .outlook{margin-bottom:96px}
  .outlook .lead-in{font-size:18px}
  .outlook h1{font-size:28px}
  .outlook h1 .num{font-size:56px}
  .outlook .wait{font-size:28px}
  .spent{grid-template-columns:1fr;gap:24px;margin-bottom:80px;padding-top:32px}
  .spent .big{font-size:48px}
  .savings{margin:-32px 0 80px}
  .savings h2{font-size:18px}
  .savings h2 .num{font-size:36px;display:block;margin:4px 0}
  .page .excluded{margin-top:56px}
  /* スマホでは表をやめて1件2行の並びにする */
  table.models-table,table.models-table tbody{display:block;width:100%}
  table.models-table thead{display:none}
  table.models-table tr{display:block;padding:14px 0;border-bottom:1px solid var(--line)}
  table.models-table td{display:none;border:0;padding:0}
  table.models-table td:first-child{display:block;font-size:16px}
  td.m{display:block !important;margin-top:4px;font-size:14px;color:var(--muted)}
  table.models-table td.m{padding-left:20px}
}
`;

/** モデルの色：カテゴリ用の固定順（dataviz の参照パレット。検証済み）。順位ではなくモデルごとに固定する */
export function modelColor(index: number): string {
  return `var(--s${(index % 4) + 1})`;
}

// 概要 ----------------------------------------------------------------------

const BASIS_LABEL = { size: "機能の大きさからの見積もり", bottomup: "機能の大きさからの見積もり", pace: "これまでのペースから" } as const;

/** 納期と比べた結果の1文（ADR 0023） */
function deadlineText(dl: NonNullable<DashboardData["deadline"]>): string | null {
  const name = `${dl.source === "user" ? "納期" : "期日"}の${jpDay(dl.dueOn)}`;
  if (dl.outlook === "on_track") return `${name}に間に合いそうです。余裕は約${dl.slackDays ?? 0}日です。`;
  if (dl.outlook === "behind") {
    const late = `このペースだと、${name}に約${dl.lateDays ?? 0}日遅れます。`;
    if (dl.neededDaysPerWeek === null) return `${late}毎日作業しても間に合いません。`;
    return dl.neededDaysPerWeek >= 7 ? `${late}毎日作業すれば間に合います。` : `${late}週${dl.neededDaysPerWeek}日作業すれば間に合います。`;
  }
  return null;
}

/** 見込みの見出しと、その下の説明の文（概要の大きな枠と、共有リンクの画面で使う） */
function OutlookBody({ d, f }: { d: DashboardData; f: MoneyFormat }) {
  const { remaining, daysLeft, totalAtCompletion, deadline } = d;
  const days = daysLeft.kind === "ok" ? daysLeft.value : null;
  const dlText = deadline === null ? null : deadlineText(deadline);
  return (
    <>
      {remaining.kind === "ok" || days !== null ? (
        <>
          <p class="lead-in">このペースだと</p>
          <h1 id="outlook-h">
            {remaining.kind === "ok" && (
              <span class="nw">
                あと約<span class="num">{f.approxBare(remaining.value.micro)}</span>
                {days !== null && "、"}
              </span>
            )}
            {days !== null &&
              (days.calendarDays === 0 ? (
                <span class="nw">まもなく</span>
              ) : (
                <span class="nw">
                  約<span class="num">{days.calendarDays}</span>日後に
                </span>
              ))}
            <span class="nw">{days !== null ? "終わりそうです" : "かかりそうです"}</span>
          </h1>
        </>
      ) : (
        <>
          <h1 id="outlook-h" class="wait">
            {d.plan === "none" ? "ここまでの金額を表示しています" : "見込みは、もうすぐ出せます"}
          </h1>
          <p class="sub">{remaining.reason}。</p>
        </>
      )}
      {days !== null && days.calendarDays > 0 && (
        <p class="sub">
          {jpDay(days.finishOn)}ごろに終わる見込みです（残り{Math.max(1, Math.ceil(days.workDays))}作業日。{BASIS_LABEL[days.basis]}）。
        </p>
      )}
      {totalAtCompletion.kind === "ok" && <p class="sub">終わるまでの合計は{f.approx(totalAtCompletion.value)}です。</p>}
      {daysLeft.kind === "insufficient" && remaining.kind === "ok" && <p class="sub">日数は、{daysLeft.reason}</p>}
      {dlText !== null && <p class="sub due">{dlText}</p>}
    </>
  );
}

const ASSUMED_NOTE = "記録がまだ少ないので、毎日2時間作業する前提で計算しています。作業を続けると、あなたのペースに合わせて計算し直します。";

/** 納期の入力（任意。ADR 0023）。本人の画面だけ */
function DeadlineForm({ d, form }: { d: DashboardData; form: { action: string; csrf: string } }) {
  const { deadline } = d;
  const deadlineForm = form;
  return (
        <details class="due-form">
          <summary>{deadline?.source === "user" ? "納期を変える" : "納期を入れる（任意）"}</summary>
          <form method="post" action={deadlineForm.action}>
            <input type="hidden" name="csrf" value={deadlineForm.csrf} />
            <label>
              納期
              <input type="date" name="due" required value={deadline?.source === "user" ? deadline.dueOn : undefined} />
            </label>
            <button type="submit">保存</button>
            {deadline?.source === "user" && (
              <button type="submit" name="clear" value="1" formnovalidate class="link">
                納期を消す
              </button>
            )}
          </form>
          <p class="hint">入れると、間に合いそうかと、間に合わせるのに週に何日作業すればよいかを出します。入れなければ、GitHub の Milestone の期日を使います。</p>
        </details>
  );
}

export function Outlook({ d, f, deadlineForm }: { d: DashboardData; f: MoneyFormat; deadlineForm?: { action: string; csrf: string } | undefined }) {
  return (
    <section class="outlook" aria-labelledby="outlook-h">
      <p class="meta">{jpDate(d.asOf)} 時点</p>
      <OutlookBody d={d} f={f} />
      {d.daysLeft.kind === "ok" && d.daysLeft.value.assumedDaily && <p class="note">{ASSUMED_NOTE}</p>}
      {deadlineForm !== undefined && d.plan === "ready" && <DeadlineForm d={d} form={deadlineForm} />}
    </section>
  );
}

export function Spent({ d, f }: { d: DashboardData; f: MoneyFormat }) {
  const total = d.progress.done + d.progress.open;
  const ratio = total === 0 ? 0 : d.progress.done / total;
  return (
    <section class="spent" aria-label="ここまで">
      <div>
        <p class="big">{f.money(d.spentMicro)}</p>
        <p>ここまでに使った金額</p>
      </div>
      <div>
        {total > 0 && (
          <>
            <p>
              全体の<strong>{percent(ratio)}</strong>が終わりました（{total}件の機能のうち{d.progress.done}件）
            </p>
            <div class="bar" role="progressbar" aria-valuenow={Math.round(ratio * 100)} aria-valuemin={0} aria-valuemax={100}>
              <span style={`width:${(ratio * 100).toFixed(1)}%`} />
            </div>
          </>
        )}
        <ul class="notes">
          {d.pace?.learned === true && d.pace.workFrequency !== null && (
            <li>
              最近は週に約{daysPerWeek(d.pace.weekdays)}日、作業した日は1日に約{duration(Math.round(d.pace.hoursPerWorkday * 3600))}作業しています
            </li>
          )}
          {d.unlinked.sessions > 0 && (
            <li>
              {total > 0 ? "一覧にない作業" : "作業"}：{f.money(d.unlinked.costMicro)}（{d.unlinked.sessions}回分）
            </li>
          )}
          <UnknownCostNotes d={d} />
        </ul>
      </div>
    </section>
  );
}

const yearMonth = (m: string) => `${m.slice(0, 4)}年${Number(m.slice(5, 7))}月`;

/**
 * サブスクで節約できた金額（ADR 0022）。すべてのリポジトリの合計で、本人の画面だけに出す。
 * 「ここまでに使った金額」（API の料金で換算）のすぐ後に置き、実際に払った額との差を1文で見せる
 */
export function SavingsSection({ s, f, settingsPath }: { s: Savings; f: MoneyFormat; settingsPath: string }) {
  if (s.kind === "none") return null;
  if (s.kind === "needs_price") {
    return (
      <section class="savings" aria-label="サブスクとの比較">
        <p>
          サブスクの月額がわからないため、節約できた金額を出せません。<a href={settingsPath}>設定でプランか月額を選ぶ</a>と表示します。
        </p>
      </section>
    );
  }
  const plans = s.plans.map((p) => (p.plan === "custom" ? "サブスク" : SUBSCRIPTION_LABEL[p.plan])).join("・");
  return (
    <section class="savings" aria-label="サブスクとの比較">
      {s.savedMicro >= 0 ? (
        <h2>
          サブスクで、ここまでに<span class="num">{f.money(s.savedMicro)}</span>節約できました
        </h2>
      ) : (
        <h2>
          今のところ、API で払うより<span class="num">{f.money(-s.savedMicro)}</span>高くついています
        </h2>
      )}
      <p>
        API の料金なら{f.money(s.apiMicro)}のところ、{plans}の料金は{f.money(s.feeMicro)}でした（{yearMonth(s.since)}から{s.months}か月分。すべてのリポジトリの合計）。
        {s.unpriced.length > 0 && <a href={settingsPath}>月額がわからないプランは入れていません</a>}
      </p>
    </section>
  );
}

/** 概要の最後に、次に手を付けそうな残りのタスクを少しだけ出し、タスクの画面へつなぐ */
function NextTasks({ d, f, tasksPath }: { d: DashboardData; f: MoneyFormat; tasksPath: string }) {
  const open = d.tasks.filter((t) => t.state !== "done").slice(0, 3);
  if (open.length === 0) return null;
  return (
    <section class="next" aria-labelledby="next-h">
      <h2 id="next-h">残りのタスク</h2>
      <ol>
        {open.map((t) => (
          <li>
            <span class="task">
              <TaskTitle t={t} />
            </span>
            <span class="sm">{t.sessions === 0 ? "まだ作業していません" : `${f.money(t.costMicro)}使用`}</span>
          </li>
        ))}
      </ol>
      <a class="more" href={tasksPath}>
        すべてのタスクを見る（{d.progress.open}件）
      </a>
    </section>
  );
}

/** 記録の抜け（ADR 0021）。共有のリポジトリで、コミットしたのに DeployCast で記録していない人 */
export interface TeamCoverage {
  /** 直近90日にコミットした人の数 */
  authors: number;
  /** 記録していない人のログイン名（引けた分だけ） */
  missing: string[];
  /** 記録していない人の数（ログイン名を引けなかった人も含む） */
  missingCount: number;
  /** 案内の文面（コピーして送る） */
  invite: string;
}

function TeamSection({ t }: { t: TeamCoverage }) {
  return (
    <section class="team" aria-labelledby="team-h">
      <h2 id="team-h">まだ記録していない人がいます</h2>
      <p class="sm">
        直近90日にコミットした{t.authors}人のうち、{t.missingCount}人は DeployCast で記録していません。この人たちが使った AI のコストは、上の金額に入っていません。
      </p>
      {t.missing.length > 0 && (
        <ul class="who">
          {t.missing.map((m) => (
            <li>@{m}</li>
          ))}
        </ul>
      )}
      <p class="sm">次の文面を送ると、ログインして PC をつなぐところまで案内できます。</p>
      <div class="cmd invite">
        <code>{t.invite}</code>
        <button type="button" data-copy={t.invite} aria-label="案内の文面をコピー">
          コピー
        </button>
      </div>
      <script dangerouslySetInnerHTML={{ __html: COPY_SCRIPT }} />
    </section>
  );
}


// 概要（2026-10-10 のデザイン見本） ---------------------------------------------------

const shortRepo = (fullName: string) => fullName.slice(fullName.indexOf("/") + 1);

/** 画面の上の「リポジトリ ＞ 名前」と、いつ時点の数字か */
function Crumb({ d, asOf }: { d: DashboardData; asOf?: boolean }) {
  return (
    <div class="crumb">
      <p>
        <span>リポジトリ</span>
        <span aria-hidden="true" class="sep">
          ›
        </span>
        <b>{shortRepo(d.project.fullName)}</b>
      </p>
      {asOf === true && <p class="asof">{jpDate(d.asOf)} 時点</p>}
    </div>
  );
}

/** 見込みの枠の右の絵（タスクのカードと、右肩上がりの線）。飾りなので読み上げない */
function HeroArt() {
  return (
    <svg class="hero-art" viewBox="0 0 360 260" aria-hidden="true" focusable="false">
      <rect x="120" y="18" width="220" height="160" rx="16" fill="#fff" opacity=".9" />
      <circle cx="150" cy="50" r="9" fill="#f5a462" />
      <rect x="170" y="44" width="80" height="8" rx="4" fill="#dbe4f0" />
      <rect x="150" y="76" width="140" height="7" rx="3.5" fill="#e8eef6" />
      <polyline points="170,150 205,128 232,140 262,108 300,88" fill="none" stroke="#3b82f6" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" />
      <circle cx="205" cy="128" r="5" fill="#3b82f6" />
      <circle cx="262" cy="108" r="5" fill="#3b82f6" />
      <circle cx="300" cy="88" r="6" fill="#3b82f6" />
      <rect x="20" y="100" width="170" height="140" rx="16" fill="#fff" />
      {[130, 164, 198].map((y) => (
        <>
          <rect x="40" y={y} width="16" height="16" rx="4" fill="#3b82f6" />
          <polyline points={`44,${y + 8} 47,${y + 11} 52,${y + 5}`} fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" />
          <rect x="66" y={y + 4} width="100" height="8" rx="4" fill="#e3e9f2" />
        </>
      ))}
    </svg>
  );
}

function Hero({ d, f }: { d: DashboardData; f: MoneyFormat }) {
  return (
    <section class="hero" aria-labelledby="outlook-h">
      <div class="hero-text outlook">
        <OutlookBody d={d} f={f} />
      </div>
      <HeroArt />
    </section>
  );
}

/** 小さな丸いアイコン（数字の種類の目印） */
/** 金額が合計に入っていない作業。会話の記録を読めなかった分は、次から記録する方法も伝える */
function UnknownCostNotes({ d }: { d: DashboardData }) {
  const other = d.unknownCostSessions - d.unreadUsageSessions;
  return (
    <>
      {d.unreadUsageSessions > 0 && (
        <li>
          {d.unreadUsageSessions}回分の作業は、会話の記録が見つからず、金額を合計に入れていません。続くときは、npx deploycast init をもう一度実行してください
        </li>
      )}
      {other > 0 && <li>{other}回分の作業は、金額を読み取れなかったため合計に入れていません</li>}
    </>
  );
}

function StatIcon({ kind }: { kind: "money" | "calendar" | "pace" | "done" | "doing" | "todo" }) {
  const paths: Record<typeof kind, string> = {
    money: "M7 5l5 7 5-7M12 12v8M8 13h8M8 16.5h8",
    calendar: "M5 7h14v12H5zM5 10.5h14M9 4.5v4M15 4.5v4",
    pace: "M13 3L6 13h5l-1 8 7-10h-5z",
    done: "M6 12.5l4 4 8-9",
    doing: "M12 7v5l3 2M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z",
    todo: "M8 12h.01M12 12h.01M16 12h.01",
  };
  return (
    <span class={`ico ico-${kind}`} aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width={kind === "todo" ? 3 : 2} stroke-linecap="round" stroke-linejoin="round">
        <path d={paths[kind]} />
      </svg>
    </span>
  );
}

function Meter({ ratio, label, tone }: { ratio: number; label: string; tone: "orange" | "blue" }) {
  const r = Math.max(0, Math.min(1, ratio));
  return (
    <div class="meter">
      <div class={`track ${tone}`} role="progressbar" aria-label={label} aria-valuenow={Math.round(r * 100)} aria-valuemin={0} aria-valuemax={100}>
        <span style={`width:${(r * 100).toFixed(1)}%`} />
      </div>
      <span class="pct">{percent(r)}</span>
    </div>
  );
}

/** 3つの小さな数字：使った金額（終わるまでの合計のうちどれだけか）・終わる日・作業のペース */
function StatCards({ d, f }: { d: DashboardData; f: MoneyFormat }) {
  const total = d.totalAtCompletion.kind === "ok" ? d.totalAtCompletion.value : null;
  const days = d.daysLeft.kind === "ok" ? d.daysLeft.value : null;
  // 終わる日までの、始めてからの時間の割合
  const start = d.pace?.startDate ?? null;
  const elapsed =
    days === null || start === null ? null : (Date.parse(d.asOf) - Date.parse(start)) / Math.max(1, Date.parse(`${days.finishOn}T23:59:59+09:00`) - Date.parse(start));
  const pace = d.pace;
  return (
    <div class="stat3">
      <section class="stat" aria-label="ここまでに使った金額">
        <StatIcon kind="money" />
        <div>
          <p class="k">ここまでに使った金額</p>
          <p class="v">{f.money(d.spentMicro)}</p>
          <p class="s">{total !== null ? `終わるまでの合計 ${f.approx(total)}` : "終わるまでの合計は、もうすぐ出せます"}</p>
        </div>
        {total !== null && total > 0 && <Meter ratio={d.spentMicro / total} label="終わるまでの合計のうち、使った割合" tone="orange" />}
      </section>
      <section class="stat" aria-label="終わる日">
        <StatIcon kind="calendar" />
        <div>
          <p class="k">終わる日</p>
          <p class="v">{days === null ? "—" : days.calendarDays === 0 ? "まもなく" : <>約{days.calendarDays}日後</>}</p>
          <p class="s">{days === null ? (d.daysLeft.kind === "insufficient" ? d.daysLeft.reason : "") : `${jpDay(days.finishOn)}ごろに終わる見込み`}</p>
        </div>
        {elapsed !== null && <Meter ratio={elapsed} label="始めてから終わる日までのうち、過ぎた割合" tone="blue" />}
      </section>
      <section class="stat" aria-label="作業のペース">
        <StatIcon kind="pace" />
        <div>
          <p class="k">作業のペース</p>
          <p class="v">{pace === null ? "—" : <>1日あたり 約{duration(Math.round(pace.hoursPerWorkday * 3600))}</>}</p>
          <p class="s">
            {pace === null
              ? "作業を始めると表示します"
              : pace.source === "accounts"
                ? "これまでのリポジトリでのペースから"
                : pace.learned && pace.workFrequency !== null
                  ? `最近は週に約${daysPerWeek(pace.weekdays)}日、作業しています`
                  : "記録が少ないため、仮の値です"}
          </p>
        </div>
      </section>
    </div>
  );
}

/** コストと進み具合の内訳：終わった割合と、機能の件数 */
function Breakdown({ d, f }: { d: DashboardData; f: MoneyFormat }) {
  const total = d.progress.done + d.progress.open;
  const ratio = total === 0 ? 0 : d.progress.done / total;
  const doing = d.tasks.filter((t) => t.state === "doing").length;
  const todo = d.tasks.filter((t) => t.state === "todo").length;
  return (
    <section class="breakdown" aria-labelledby="bd-h">
      <div class="bd-head">
        <h2 id="bd-h">コストと進み具合の内訳</h2>
        {total > 0 && (
          <div class="bd-progress">
            <p>
              全体の<strong>{percent(ratio)}</strong>が終わりました（{total}件の機能のうち{d.progress.done}件）
            </p>
            <div class="track blue" role="progressbar" aria-label="終わった機能の割合" aria-valuenow={Math.round(ratio * 100)} aria-valuemin={0} aria-valuemax={100}>
              <span style={`width:${(ratio * 100).toFixed(1)}%`} />
            </div>
          </div>
        )}
      </div>
      {total > 0 && (
        <dl class="bd-counts">
          <div>
            <dt>全体の機能</dt>
            <dd>
              {total}
              <small>件</small>
            </dd>
          </div>
          <div>
            <dt>完了</dt>
            <dd>
              {d.progress.done}
              <small>件</small>
            </dd>
          </div>
          <div>
            <dt>作業中</dt>
            <dd>
              {doing}
              <small>件</small>
            </dd>
          </div>
          <div>
            <dt>未着手</dt>
            <dd>
              {todo}
              <small>件</small>
            </dd>
          </div>
        </dl>
      )}
      <ul class="notes">
        {d.unlinked.sessions > 0 && (
          <li>
            {total > 0 ? "一覧にない作業" : "作業"}：{f.money(d.unlinked.costMicro)}（{d.unlinked.sessions}回分）
          </li>
        )}
        <UnknownCostNotes d={d} />
      </ul>
    </section>
  );
}

function InfoNote({ children }: { children: Child }) {
  return (
    <p class="info" role="note">
      <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
        <circle cx="12" cy="12" r="9" />
        <path d="M12 11v5M12 8h.01" />
      </svg>
      <span>{children}</span>
    </p>
  );
}

export function OverviewPage({
  d,
  f,
  tasksPath,
  sharePath,
  team,
  savings,
  deadlineForm,
  cliUpdate,
}: {
  d: DashboardData;
  f: MoneyFormat;
  tasksPath: string;
  /** 納期の入力（本人の画面だけ。共有リンクでは出さない） */
  deadlineForm?: { action: string; csrf: string } | undefined;
  sharePath?: string | undefined;
  team?: TeamCoverage | null | undefined;
  /** サブスクで節約できた金額（本人の画面だけ。ADR 0022） */
  savings?: { s: Savings; settingsPath: string } | undefined;
  /** 本人の PC の記録ツールが、自動更新のない古い版か（本人の画面だけ。ADR 0033） */
  cliUpdate?: boolean | undefined;
}) {
  const assumed = d.daysLeft.kind === "ok" && d.daysLeft.value.assumedDaily;
  return (
    <div class="page dash">
      {cliUpdate === true && (
        <InfoNote>
          このPCの記録ツールが古い版です。ターミナルで1回だけ <code>npx deploycast@latest init</code> を実行してください。次からは自動で新しい版になります。
        </InfoNote>
      )}
      <Crumb d={d} asOf />
      <Hero d={d} f={f} />
      <StatCards d={d} f={f} />
      {assumed && <InfoNote>{ASSUMED_NOTE}</InfoNote>}
      {deadlineForm !== undefined && d.plan === "ready" && <DeadlineForm d={d} form={deadlineForm} />}
      <Breakdown d={d} f={f} />
      {savings !== undefined && <SavingsSection s={savings.s} f={f} settingsPath={savings.settingsPath} />}
      {team != null && <TeamSection t={team} />}
      <NextTasks d={d} f={f} tasksPath={tasksPath} />
      {sharePath !== undefined && (
        <p class="share-link">
          <a href={sharePath}>この進み具合を、閲覧専用のリンクで共有する</a>
        </p>
      )}
      <Footnote />
    </div>
  );
}

// タスク --------------------------------------------------------------------

function TaskTitle({ t }: { t: TaskRow }) {
  return <span>{t.title}</span>;
}

/** 状態の表示。作業中のうち完了候補は分けて出す（確認は任意。押さなくても push されるか7日たてば完了になる） */
function stateView(t: TaskRow): { key: "todo" | "doing" | "candidate" | "done"; label: string } {
  if (t.state === "done") return { key: "done", label: "完了" };
  if (t.state === "doing") return t.candidate ? { key: "candidate", label: "完了候補" } : { key: "doing", label: "作業中" };
  return { key: "todo", label: "未着手" };
}

/** 状態を1クリックで直すボタン（ADR 0012 §3）。直した状態は自動の判定より優先する */
function StateFix({ t, csrf, action }: { t: TaskRow; csrf: string; action: string }) {
  const choices: { value: "done" | "doing" | "auto"; label: string }[] = [];
  if (t.state !== "done") choices.push({ value: "done", label: "完了にする" });
  if (t.state === "done") choices.push({ value: "doing", label: "作業中に戻す" });
  if (t.stateSource === "user") choices.push({ value: "auto", label: "自動の判定に戻す" });
  return (
    <form method="post" action={action} class="fix">
      <input type="hidden" name="csrf" value={csrf} />
      {choices.map((c) => (
        <button type="submit" name="state" value={c.value} aria-label={`${t.title} を${c.label}`}>
          {c.label}
        </button>
      ))}
    </form>
  );
}

/** 状態を直すメニュー（行の右端の「…」）。直した状態は自動の判定より優先する（ADR 0012 §3） */
function RowMenu({ t, csrf, action }: { t: TaskRow; csrf: string; action: string }) {
  return (
    <details class="rowmenu">
      <summary aria-label={`${t.title} の状態を直す`}>
        <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
          <circle cx="5" cy="12" r="1.8" />
          <circle cx="12" cy="12" r="1.8" />
          <circle cx="19" cy="12" r="1.8" />
        </svg>
      </summary>
      <div class="menu">
        <StateFix t={t} csrf={csrf} action={action} />
      </div>
    </details>
  );
}

/** 更新の列の下に添える、状態の決め方 */
function sourceNote(t: TaskRow): string | null {
  if (t.candidate) return t.stateSource === "agent" ? "AI が完了を申告。push で完了" : "仕上げのコミットあり。7日で完了";
  if (t.state !== "done") return t.stateSource === "user" ? "手で変更" : null;
  return { user: "手で変更", agent: "AI が申告", auto: "自動で判定", issue: "Issue が完了", activity: null }[t.stateSource];
}

function TaskLine({
  t,
  f,
  csrf,
  action,
  hideCost,
  maxCost,
  bulkForm,
}: {
  t: TaskRow;
  f: MoneyFormat;
  csrf?: string | undefined;
  action?: string | undefined;
  hideCost?: boolean | undefined;
  /** いちばん金額の多いタスクの金額（金額の棒の長さの基準） */
  maxCost: number;
  /** まとめて直すフォームの id（共有リンクでは渡さない） */
  bulkForm?: string | undefined;
}) {
  const st = stateView(t);
  const note = sourceNote(t);
  const worked = t.sessions > 0;
  const cost = worked && hideCost !== true ? f.money(t.costMicro) : "";
  const time = worked && t.activeSeconds > 0 ? duration(t.activeSeconds) : "";
  const model = worked && t.models[0] !== undefined ? modelLabel(t.models[0]) : "";
  const updated = t.lastActivityAt ?? t.closedAt;
  const mobile = [cost, time, model, updated === null ? "" : `${jpDate(updated)}更新`].filter((v) => v !== "").join("・");
  const filterKey = st.key === "candidate" ? "doing" : st.key;
  return (
    <tr
      class={st.key}
      data-state={filterKey}
      data-no={t.number}
      data-cost={t.costMicro}
      data-time={t.activeSeconds}
      data-updated={updated ?? ""}
      data-text={`${t.title} ${t.description ?? ""} ${model}`.toLowerCase()}
    >
      {bulkForm !== undefined && (
        <td class="c-sel">
          <input type="checkbox" name="ids" value={t.id} form={bulkForm} aria-label={`${t.title}を選ぶ`} />
        </td>
      )}
      <td class="c-no">{t.number}</td>
      <td class="task">
        <span class="t">{t.title}</span>
        {t.description !== null && <span class="desc">{t.description}</span>}
      </td>
      {hideCost !== true && (
        <td class="c-cost">
          {worked ? (
            <span class="costbar">
              <span class="track" aria-hidden="true">
                <span style={`width:${maxCost === 0 ? 0 : ((t.costMicro / maxCost) * 100).toFixed(1)}%`} />
              </span>
              <span class="n">{cost}</span>
            </span>
          ) : (
            <span class="none">—</span>
          )}
        </td>
      )}
      <td class="c-time">{time === "" ? <span class="none">—</span> : time}</td>
      <td class="c-model">{model === "" ? <span class="none">—</span> : <span class="chip">{model}</span>}</td>
      <td class="c-state">
        <span class={`st ${st.key}`}>{st.label}</span>
      </td>
      <td class="c-upd">
        {updated === null ? <span class="none">—</span> : jpDate(updated)}
        {note !== null && <small>{note}</small>}
      </td>
      <td class="c-act">{csrf !== undefined && action !== undefined && <RowMenu t={t} csrf={csrf} action={action} />}</td>
      {mobile !== "" && <td class="m">{mobile}</td>}
    </tr>
  );
}

/** 絞り込み・検索・並べ替え。ページを読み直さずに、手元で行を出し分ける（スクリプトが動かなければ、すべてを番号順に出す） */
const TASK_FILTER_SCRIPT = `
(() => {
  const root = document.querySelector('[data-taskboard]');
  if (!root) return;
  root.classList.add('js');
  const body = root.querySelector('tbody');
  const rows = [...body.querySelectorAll('tr')];
  const tabs = [...root.querySelectorAll('[data-filter]')];
  const q = root.querySelector('input[type=search]');
  const sort = root.querySelector('select[name=sort]');
  const empty = root.querySelector('.empty-row');
  let state = 'all';
  const apply = () => {
    const word = (q.value || '').trim().toLowerCase();
    const key = sort.value;
    const by = {
      no: (a, b) => a.dataset.no - b.dataset.no,
      updated: (a, b) => (b.dataset.updated || '').localeCompare(a.dataset.updated || '') || a.dataset.no - b.dataset.no,
      cost: (a, b) => b.dataset.cost - a.dataset.cost || a.dataset.no - b.dataset.no,
      time: (a, b) => b.dataset.time - a.dataset.time || a.dataset.no - b.dataset.no,
    }[key];
    let shown = 0;
    for (const r of [...rows].sort(by)) {
      const ok = (state === 'all' || r.dataset.state === state) && (word === '' || r.dataset.text.includes(word));
      r.hidden = !ok;
      if (ok) shown++;
      body.appendChild(r);
    }
    empty.hidden = shown !== 0;
  };
  for (const t of tabs) t.addEventListener('click', () => {
    state = t.dataset.filter;
    for (const x of tabs) x.setAttribute('aria-pressed', String(x === t));
    apply();
  });
  q.addEventListener('input', apply);
  sort.addEventListener('change', apply);
  // まとめて直す：表示している行をすべて選ぶ・選んだ件数を出す・選んでいなければボタンを押せない
  const all = root.querySelector('[data-select-all]');
  if (all) {
    const label = root.querySelector('[data-selected-label]');
    const buttons = [...root.querySelectorAll('[data-bulk-button]')];
    const boxes = () => rows.map((r) => r.querySelector('input[name=ids]')).filter(Boolean);
    const update = () => {
      const n = boxes().filter((b) => b.checked).length;
      label.textContent = n === 0 ? '表示している機能をすべて選ぶ' : n + '件を選んでいます';
      for (const b of buttons) b.disabled = n === 0;
      const shown = rows.filter((r) => !r.hidden).map((r) => r.querySelector('input[name=ids]'));
      all.checked = shown.length > 0 && shown.every((b) => b.checked);
    };
    all.addEventListener('change', () => {
      for (const r of rows) if (!r.hidden) r.querySelector('input[name=ids]').checked = all.checked;
      update();
    });
    body.addEventListener('change', update);
    for (const t of tabs) t.addEventListener('click', update);
    q.addEventListener('input', update);
    update();
  }
})();
`;

/**
 * タスクの一覧（ADR 0012）。要件定義書から作った機能を表で並べ、状態（未着手／作業中／完了候補／完了）と最後に動いた日を出す。
 * 見積もり額は出さない。上に件数と全体の進み具合、表の上に絞り込み・検索・並べ替え
 */
export function TasksPage({
  d,
  f,
  csrf,
  stateAction,
  bulkAction,
  bulkDone,
  hideCost,
  title = "タスク",
}: {
  d: DashboardData;
  f: MoneyFormat;
  /** 共有リンク（閲覧専用）では渡さない。状態を直すメニューを出さない */
  csrf?: string | undefined;
  stateAction?: ((id: string) => string) | undefined;
  /** 選んだ機能の状態をまとめて直す送り先（共有リンクでは渡さない） */
  bulkAction?: string | undefined;
  /** 直したあとの知らせ（何件を直したか） */
  bulkDone?: { count: number; state: "done" | "auto" } | undefined;
  /** 共有リンクの「金額を隠す」 */
  hideCost?: boolean | undefined;
  title?: string | undefined;
}) {
  if (d.tasks.length === 0) {
    return (
      <div class="page dash">
        <Crumb d={d} />
        <h1 class="title">タスク</h1>
        <p class="lead">
          {d.plan === "none"
            ? "既定のブランチに、まだ要件定義書が見つかりません。要件定義書（.md や .txt）を既定のブランチに push すると、探して機能の一覧をつくります。ここまでの金額は概要で見られます。"
            : "Claude Code・Codex・Antigravity のどれかでこのリポジトリの作業を始めると、既定のブランチに push された要件定義書（.md や .txt）を探して、機能の一覧をつくり、ここに並べます。要件定義書は push してください。"}
        </p>
        <Footnote />
      </div>
    );
  }

  const tasks = [...d.tasks].sort((a, b) => a.number - b.number);
  const bulk = csrf !== undefined && bulkAction !== undefined ? "bulk-state" : undefined;
  const count = (k: TaskRow["state"]) => tasks.filter((t) => t.state === k).length;
  const done = count("done");
  const ratio = done / tasks.length;
  const maxCost = Math.max(0, ...tasks.map((t) => t.costMicro));
  const filters: { key: string; label: string; n: number }[] = [
    { key: "all", label: "すべて", n: tasks.length },
    { key: "todo", label: "未着手", n: count("todo") },
    { key: "doing", label: "作業中", n: count("doing") },
    { key: "done", label: "完了", n: done },
  ];

  return (
    <div class="page dash">
      <Crumb d={d} />
      <h1 class="title">{title}</h1>
      <p class="lead">
        要件定義書からつくった機能の一覧です。コミットと作業から状態を自動で判定します。{csrf !== undefined && (bulkAction !== undefined ? "違っていたら、1件ずつでも、まとめてでも直せます。" : "違っていたら、機能ごとに直せます。")}
      </p>
      <div class="stat4">
        <section class="stat" aria-label="完了">
          <StatIcon kind="done" />
          <div>
            <p class="k">完了</p>
            <p class="v">{done}</p>
          </div>
        </section>
        <section class="stat" aria-label="作業中">
          <StatIcon kind="doing" />
          <div>
            <p class="k">作業中</p>
            <p class="v">{count("doing")}</p>
          </div>
        </section>
        <section class="stat" aria-label="未着手">
          <StatIcon kind="todo" />
          <div>
            <p class="k">未着手</p>
            <p class="v">{count("todo")}</p>
          </div>
        </section>
        <section class="stat whole" aria-label="全体の進み具合">
          <p class="k">全体の進み具合</p>
          <p class="v">
            {percent(ratio)}
            <small>
              （{done} / {tasks.length}件）
            </small>
          </p>
          <div class="track blue" role="progressbar" aria-label="終わった機能の割合" aria-valuenow={Math.round(ratio * 100)} aria-valuemin={0} aria-valuemax={100}>
            <span style={`width:${(ratio * 100).toFixed(1)}%`} />
          </div>
        </section>
      </div>

      <div class="taskboard" data-taskboard>
        <div class="toolbar">
          <div class="tabs" role="group" aria-label="状態で絞り込む">
            {filters.map((x) => (
              <button type="button" data-filter={x.key} aria-pressed={x.key === "all" ? "true" : "false"}>
                {x.label}
                <span class="cnt">{x.n}</span>
              </button>
            ))}
          </div>
          <label class="search">
            <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
              <circle cx="11" cy="11" r="6.5" />
              <path d="M16 16l4 4" />
            </svg>
            <input type="search" placeholder="機能の名前やモデルで探す" aria-label="機能の名前やモデルで探す" />
          </label>
          <select name="sort" aria-label="並べ替え">
            <option value="no">番号順</option>
            <option value="updated">更新日（新しい順）</option>
            {hideCost !== true && <option value="cost">ここまで（多い順）</option>}
            <option value="time">作業時間（長い順）</option>
          </select>
        </div>
        {bulk !== undefined && csrf !== undefined && bulkAction !== undefined && (
          <form id={bulk} class="bulkbar" method="post" action={bulkAction}>
            <input type="hidden" name="csrf" value={csrf} />
            <label class="all">
              <input type="checkbox" data-select-all aria-label="表示している機能をすべて選ぶ" />
              <span data-selected-label>表示している機能をすべて選ぶ</span>
            </label>
            <button type="submit" name="state" value="done" data-bulk-button>
              選んだ機能を完了にする
            </button>
            <button type="submit" name="state" value="auto" class="secondary" data-bulk-button>
              自動の判定に戻す
            </button>
            {bulkDone !== undefined && (
              <p class="saved" role="status">
                {bulkDone.count}件を{bulkDone.state === "done" ? "完了にしました" : "自動の判定に戻しました"}。
              </p>
            )}
          </form>
        )}
        <div class="tablecard">
          <table class={bulk === undefined ? "tasks" : "tasks selectable"}>
            <thead>
              <tr>
                {bulk !== undefined && (
                  <th class="c-sel">
                    <span class="vh">選ぶ</span>
                  </th>
                )}
                <th class="c-no">#</th>
                <th>機能</th>
                {hideCost !== true && <th class="c-cost">ここまで</th>}
                <th class="c-time">作業時間</th>
                <th class="c-model">モデル</th>
                <th class="c-state">状態</th>
                <th class="c-upd">更新</th>
                <th class="c-act">
                  <span class="vh">操作</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {tasks.map((t) => (
                <TaskLine t={t} f={f} csrf={csrf} action={stateAction?.(t.id)} hideCost={hideCost} maxCost={maxCost} bulkForm={bulk} />
              ))}
            </tbody>
          </table>
          <p class="empty-row" hidden>
            当てはまる機能がありません。
          </p>
        </div>
        <script dangerouslySetInnerHTML={{ __html: TASK_FILTER_SCRIPT }} />
      </div>
      {d.unlinked.sessions > 0 && hideCost !== true && (
        <p class="meta unlinked">一覧にない作業：{f.money(d.unlinked.costMicro)}（{d.unlinked.sessions}回分）</p>
      )}
      {hideCost !== true && <Footnote />}
    </div>
  );
}

// モデル --------------------------------------------------------------------

export interface CompareView {
  /** 有料機能を使えない人には、説明だけを出す */
  locked: boolean;
  rows: { modelId: string; remainingMicro: number; basis: "crowd_gamma" | "same_tokens"; current: boolean }[] | null;
  /** みんなの実績からの見積もり（出さない設定なら undefined） */
  crowd?: { micro: number; features: number } | null | undefined;
}

function CompareSection({ c, f }: { c: CompareView; f: MoneyFormat }) {
  return (
    <section class="compare" aria-labelledby="compare-h">
      <h2 id="compare-h">残りを別のモデルで作ったら</h2>
      {c.locked ? (
        <p class="sm">有料プランの機能です（準備中）。</p>
      ) : c.rows === null ? (
        <p class="sm">「あといくら」が出るようになると、モデルごとに比べられます。</p>
      ) : (
        <>
          <p class="sm">
            残りの機能を、それぞれのモデルだけで作った場合の見込みです。キャッシュの使い方はこのリポジトリの実績と同じとみなしています。
            {c.rows.some((r) => r.basis === "same_tokens") && "「同じトークン数」のモデルは、モデルによるトークン数の違いをまだ反映できていません。"}
          </p>
          <table class="models-table">
            <thead>
              <tr>
                <th>モデル</th>
                <th class="n">あと</th>
                <th class="n">トークン数</th>
              </tr>
            </thead>
            <tbody>
              {c.rows.map((r) => (
                <tr>
                  <td>
                    {modelLabel(r.modelId)}
                    {r.current && <span class="sm">（今いちばん使っているモデル）</span>}
                  </td>
                  <td class="n">{f.approx(r.remainingMicro)}</td>
                  <td class="n sm">{r.basis === "crowd_gamma" ? "みんなの実績で補正" : "同じトークン数"}</td>
                  <td class="m">
                    {f.approx(r.remainingMicro)}・{r.basis === "crowd_gamma" ? "みんなの実績で補正" : "同じトークン数"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {c.crowd !== undefined && !c.locked && (
        <p class="crowd">
          {c.crowd === null
            ? "みんなの実績からの見積もりは、確定した機能がたまると出せます。"
            : `みんなの実績からの見積もり：残りの${c.crowd.features}件で、あと${f.approx(c.crowd.micro)}`}
        </p>
      )}
    </section>
  );
}

export function ModelsPage({ rows, f, compare }: { rows: ModelRow[]; f: MoneyFormat; compare?: CompareView | undefined }) {
  const total = rows.reduce((a, r) => a + r.costMicro, 0);
  return (
    <div class="page">
      <h1 class="title">モデル</h1>
      <p class="lead">どのモデルにいくら使い、そのタスクがどれだけそのまま受け入れられたか。</p>
      <div class="share" aria-hidden="true">
        {rows.map((r, i) => (
          <span style={`width:${total === 0 ? 0 : ((r.costMicro / total) * 100).toFixed(2)}%;background:${modelColor(i)}`} />
        ))}
      </div>
      <table class="models-table">
        <thead>
          <tr>
            <th>モデル</th>
            <th class="n">金額</th>
            <th class="n">主に使ったタスク</th>
            <th class="n">1タスクあたり</th>
            <th class="n">そのまま受け入れられた割合</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr>
              <td>
                <span class="key" aria-hidden="true" style={`background:${modelColor(i)}`} />
                {modelLabel(r.modelId)}
              </td>
              <td class="n">{f.money(r.costMicro)}</td>
              <td class="n">{r.tasks}件</td>
              <td class="n">{r.avgCostPerDoneTaskMicro === null ? "—" : f.money(r.avgCostPerDoneTaskMicro)}</td>
              <td class="n">
                {r.acceptanceRate === null ? (
                  "—"
                ) : (
                  <>
                    {percent(r.acceptanceRate)} <span class="sm">（{r.finishedTasks}件中）</span>
                  </>
                )}
              </td>
              <td class="m">
                {[f.money(r.costMicro), `${r.tasks}件のタスク`, r.acceptanceRate === null ? null : `受け入れ ${percent(r.acceptanceRate)}（${r.finishedTasks}件中）`]
                  .filter((v) => v !== null)
                  .join("・")}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p class="footnote">
        「そのまま受け入れられた」は、マージされ、取り消し（revert）も、2週間以内の手直しもなかったタスクです。
      </p>
      {compare !== undefined && <CompareSection c={compare} f={f} />}
    </div>
  );
}

export function Footnote() {
  return (
    <p class="footnote">
      金額は、AIの利用量をAPIの料金表で換算したものです。定額プランをお使いの場合、実際の請求額とは異なります。
      見込みは、これまでに終わったタスクの平均とペースから計算しています。
    </p>
  );
}
