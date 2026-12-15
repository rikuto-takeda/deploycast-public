/**
 * 運営者の画面「プロンプトの推移」：プロジェクトごとに、プロンプトの回数を時系列で見せる。
 * 上は日ごとの回数（棒。完了のあとの手戻りは斜線で重ねる）、下は機能ごとの累計（階段の線）。
 * 線に色を付けるのは回数の多い4つの機能だけ（色の見分けがつく数。ほかは灰色の細い線）。
 * 色だけに頼らないよう、凡例・線の端の名前・表を必ず添える
 */
import type { FeatureSeries, ProjectTimeline } from "../estimate/prompt-timeline.ts";
import { AdminNav } from "./admin-pages.tsx";
import { jpDay } from "./format.ts";

const TOP = 4;
const SERIES = ["var(--s1)", "var(--s2)", "var(--s3)", "var(--s4)"];

export const promptsCss = `
.pt-proj{padding:64px 0 0}
.pt-proj h2{font-size:24px;margin:0 0 4px;overflow-wrap:anywhere}
.pt-proj .facts{color:var(--muted);font-size:14px;margin:0 0 32px}
.pt-proj .facts b{color:var(--text);font-size:28px;font-variant-numeric:tabular-nums;margin-right:4px}
.pt-proj h3{font-size:16px;margin:0 0 8px}
.pt-chart{margin:0 0 40px;max-width:880px}
.pt-chart svg{display:block;width:100%;height:auto;overflow:visible}
.pt-chart text{font:12px system-ui,sans-serif;fill:var(--muted);font-variant-numeric:tabular-nums}
.pt-chart text.pt-lbl{fill:var(--text);font-size:13px}
.pt-chart .pt-grid{stroke:var(--line);stroke-width:1}
.pt-chart .pt-bar:not(.pt-rw){fill:var(--action)}
.pt-chart .pt-hit{fill:transparent}
.pt-chart g.pt-slot:hover .pt-bar{opacity:.8}
.pt-chart .pt-ln{fill:none;stroke-width:2;stroke-linejoin:round}
.pt-chart .pt-ln.pt-other{stroke:var(--muted);stroke-opacity:.3;stroke-width:1}
.pt-chart .pt-ln-hit{fill:none;stroke:transparent;stroke-width:12}
.pt-chart g.pt-series:hover .pt-ln{stroke-width:3}
.pt-chart g.pt-series:hover .pt-ln.pt-other{stroke-opacity:.8;stroke-width:1.5}
.pt-legend{display:flex;gap:8px 24px;flex-wrap:wrap;margin:0 0 12px;padding:0;list-style:none;font-size:13px;color:var(--muted)}
.pt-legend li{display:flex;align-items:center;gap:8px}
.pt-legend li b{color:var(--text);font-weight:400}
.pt-legend .pt-sw{display:inline-block;width:16px;height:2px;flex:none}
.pt-legend .pt-sw.pt-bar{width:12px;height:12px;background:var(--action)}
.pt-legend .pt-sw.pt-rw{width:12px;height:12px;background:repeating-linear-gradient(135deg,var(--action) 0 2px,var(--bg) 2px 4px);outline:1px solid var(--action);outline-offset:-1px}
.pt-legend .pt-sw.pt-other{background:var(--muted);opacity:.4;height:1px}
@media (max-width:600px){.pt-proj{padding-top:48px}.pt-chart text{font-size:22px}.pt-chart text.pt-lbl{display:none}.pt-chart .pt-ln{stroke-width:3}}
`;

const num = (n: number) => n.toLocaleString("ja-JP");
const short = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;

export function featureLabel(f: Pick<FeatureSeries, "ordinal" | "name">): string {
  const no = f.ordinal === null ? "" : `#${f.ordinal} `;
  return `${no}${f.name ?? "名前の分からない機能"}`;
}

/** 0 から max までを、1・2・5 の刻みで4つほどに分ける */
export function niceTicks(max: number): number[] {
  if (max <= 0) return [0];
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((k) => k * pow).find((s) => s >= raw) ?? 10 * pow;
  const st = Math.max(1, step);
  const out: number[] = [];
  for (let v = 0; v < max + st; v += st) out.push(v);
  return out;
}

/** 日付の目盛りは6つほどに間引く */
function dayTicks(days: string[]): number[] {
  const step = Math.max(1, Math.ceil(days.length / 6));
  const out: number[] = [];
  for (let i = 0; i < days.length; i += step) out.push(i);
  return out;
}

const W = 720;
/** 上下のグラフで日付の位置をそろえるため、余白は共通にする（右は線の端の名前の分） */
const M = { l: 48, r: 168, t: 12, b: 32 };
/** 日が少ないときに棒が太くなりすぎないように */
const MAX_BAR = 24;

function DailyBars({ t }: { t: ProjectTimeline }) {
  const H = 200;
  const m = M;
  const ticks = niceTicks(Math.max(...t.daily.map((d) => d.n)));
  const top = ticks[ticks.length - 1] as number;
  const slot = (W - m.l - m.r) / t.days.length;
  const gap = slot >= 6 ? 2 : 0;
  const y = (v: number) => H - m.b - (v / Math.max(1, top)) * (H - m.t - m.b);
  const hatch = `pt-hatch-${t.projectId}`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${t.project} の日ごとのプロンプトの回数。値は下の表にあります`}>
      <defs>
        <pattern id={hatch} width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <rect width="4" height="4" fill="var(--bg)" />
          <rect width="2" height="4" fill="var(--action)" />
        </pattern>
      </defs>
      {ticks.map((v) => (
        <>
          <line class="pt-grid" x1={m.l} x2={W - m.r} y1={y(v)} y2={y(v)} />
          <text x={m.l - 8} y={y(v) + 4} text-anchor="end">
            {num(v)}
          </text>
        </>
      ))}
      {dayTicks(t.days).map((i) => (
        <text x={m.l + (i + 0.5) * slot} y={H - m.b + 20} text-anchor="middle">
          {short(t.days[i] as string)}
        </text>
      ))}
      {t.daily.map((d, i) => {
        const w = Math.min(MAX_BAR, Math.max(1, slot - gap));
        const x = m.l + i * slot + (slot - w) / 2;
        const plain = d.n - d.rework;
        return (
          <g class="pt-slot">
            <rect class="pt-hit" x={m.l + i * slot} y={m.t} width={slot} height={H - m.t - m.b}>
              <title>{`${jpDay(t.days[i] as string)}：${num(d.n)}回${d.rework > 0 ? `（うち手戻り ${num(d.rework)}回）` : ""}`}</title>
            </rect>
            {plain > 0 && <rect class="pt-bar" x={x} y={y(plain)} width={w} height={y(0) - y(plain)} pointer-events="none" />}
            {d.rework > 0 && <rect class="pt-bar pt-rw" fill={`url(#${hatch})`} x={x} y={y(d.n)} width={w} height={y(plain) - y(d.n)} pointer-events="none" />}
          </g>
        );
      })}
    </svg>
  );
}

/** 累計の階段の線（その日の終わりの累計を、その日の幅だけ水平に引く） */
function stepPath(cum: number[], x0: number, slot: number, y: (v: number) => number): string {
  let d = `M${x0.toFixed(1)},${y(0).toFixed(1)}`;
  cum.forEach((c, i) => {
    d += ` V${y(c).toFixed(1)} H${(x0 + (i + 1) * slot).toFixed(1)}`;
  });
  return d;
}

/** 線の端の名前が重ならないよう、上から順に最低 gap ずつ離す */
export function spreadLabels(ys: number[], gap: number, min: number, max: number): number[] {
  const order = ys.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(ys.length);
  let prev = -Infinity;
  for (const [v, i] of order) {
    const p = Math.max(v, prev + gap, min);
    out[i] = p;
    prev = p;
  }
  // 下にはみ出したら、下から押し戻す
  let next = Infinity;
  for (const [, i] of [...order].reverse()) {
    const p = Math.min(out[i] as number, next - gap, max);
    out[i] = p;
    next = p;
  }
  return out;
}

function CumulativeLines({ t }: { t: ProjectTimeline }) {
  const H = 260;
  const m = M;
  const ticks = niceTicks(Math.max(...t.features.map((f) => f.total)));
  const top = ticks[ticks.length - 1] as number;
  const slot = (W - m.l - m.r) / t.days.length;
  const y = (v: number) => H - m.b - (v / Math.max(1, top)) * (H - m.t - m.b);
  const lead = t.features.slice(0, TOP);
  const rest = t.features.slice(TOP);
  const labelYs = spreadLabels(lead.map((f) => y(f.total)), 16, m.t + 4, H - m.b);
  const cut = (s: string) => (s.length > 11 ? `${s.slice(0, 10)}…` : s);
  const tip = (f: FeatureSeries) =>
    `${featureLabel(f)}\n${num(f.total)}回${f.rework > 0 ? `（うち手戻り ${num(f.rework)}回）` : ""}・${jpDay(f.firstDay)}〜${jpDay(f.lastDay)}`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${t.project} の機能ごとのプロンプトの累計。値は下の表にあります`}>
      {ticks.map((v) => (
        <>
          <line class="pt-grid" x1={m.l} x2={W - m.r} y1={y(v)} y2={y(v)} />
          <text x={m.l - 8} y={y(v) + 4} text-anchor="end">
            {num(v)}
          </text>
        </>
      ))}
      {dayTicks(t.days).map((i) => (
        <text x={m.l + (i + 0.5) * slot} y={H - m.b + 20} text-anchor="middle">
          {short(t.days[i] as string)}
        </text>
      ))}
      {rest.map((f) => {
        const d = stepPath(f.cumulative, m.l, slot, y);
        return (
          <g class="pt-series">
            <path class="pt-ln pt-other" d={d} />
            <path class="pt-ln-hit" d={d}>
              <title>{tip(f)}</title>
            </path>
          </g>
        );
      })}
      {[...lead].reverse().map((f) => {
        const i = lead.indexOf(f);
        const d = stepPath(f.cumulative, m.l, slot, y);
        return (
          <g class="pt-series">
            <path class="pt-ln" d={d} stroke={SERIES[i]} />
            <path class="pt-ln-hit" d={d}>
              <title>{tip(f)}</title>
            </path>
            <circle cx={W - m.r} cy={y(f.total)} r={3.5} fill={SERIES[i]} />
            <text class="pt-lbl" x={W - m.r + 10} y={(labelYs[i] as number) + 4}>
              {cut(featureLabel(f))}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

function ProjectBlock({ t }: { t: ProjectTimeline }) {
  const lead = t.features.slice(0, TOP);
  const rest = t.features.length - lead.length;
  const id = `pt-${t.projectId}`;
  return (
    <section class="pt-proj" aria-labelledby={id}>
      <h2 id={id}>{t.project}</h2>
      <p class="facts">
        <b>{num(t.total)}</b>回 ・ 機能 {num(t.features.length)}個 ・ {jpDay(t.days[0] as string)}〜{jpDay(t.days[t.days.length - 1] as string)}
        {t.unassigned > 0 && `（どの機能か分からない ${num(t.unassigned)}回は、日ごとの回数にだけ入れています）`}
      </p>

      <h3>日ごとの回数</h3>
      {t.rework > 0 && (
        <ul class="pt-legend">
          <li>
            <span class="pt-sw pt-bar" aria-hidden="true" />
            プロンプト
          </li>
          <li>
            <span class="pt-sw pt-rw" aria-hidden="true" />
            うち、完了した機能への手戻り（{num(t.rework)}回）
          </li>
        </ul>
      )}
      <div class="pt-chart">
        <DailyBars t={t} />
      </div>

      {t.features.length > 0 && (
        <>
          <h3>機能ごとの累計</h3>
          <ul class="pt-legend">
            {lead.map((f, i) => (
              <li>
                <span class="pt-sw" style={`background:${SERIES[i]}`} aria-hidden="true" />
                <b>{featureLabel(f)}</b>
                {num(f.total)}回
              </li>
            ))}
            {rest > 0 && (
              <li>
                <span class="pt-sw pt-other" aria-hidden="true" />
                ほかの {num(rest)}個の機能
              </li>
            )}
          </ul>
          <div class="pt-chart">
            <CumulativeLines t={t} />
          </div>
        </>
      )}

      <details class="fold">
        <summary>機能ごとの回数の表</summary>
        <div class="scroll">
          <table class="mid-t">
            <thead>
              <tr>
                <th>機能</th>
                <th class="n">回数</th>
                <th class="n">うち手戻り</th>
                <th>最初</th>
                <th>最後</th>
              </tr>
            </thead>
            <tbody>
              {t.features.map((f) => (
                <tr>
                  <td>{featureLabel(f)}</td>
                  <td class="n">{num(f.total)}</td>
                  <td class="n">{f.rework === 0 ? "—" : num(f.rework)}</td>
                  <td>{jpDay(f.firstDay)}</td>
                  <td>{jpDay(f.lastDay)}</td>
                </tr>
              ))}
              {t.unassigned > 0 && (
                <tr>
                  <td>どの機能か分からない</td>
                  <td class="n">{num(t.unassigned)}</td>
                  <td class="n">—</td>
                  <td>—</td>
                  <td>—</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

export function PromptsPage({ timelines }: { timelines: ProjectTimeline[] }) {
  return (
    <div class="page admin">
      <style dangerouslySetInnerHTML={{ __html: promptsCss }} />
      <AdminNav current="prompts" />
      <h1 class="title">プロンプトの推移</h1>
      <p class="spend-note">
        プロジェクトごとに、いつ・どの機能にプロンプトを送ったかを、日本時間の日付で並べています。どの機能かは、毎日の集計で決め直すので、今日の分は次の集計のあとに出ます。機能の名前は復号して表示しています。外部には出さないでください。
      </p>
      {timelines.length === 0 ? (
        <p class="empty" style="margin-top:32px">
          まだデータがありません。プロンプトごとの記録が届き、毎日の集計が済むと出ます。
        </p>
      ) : (
        timelines.map((t) => <ProjectBlock t={t} />)
      )}
    </div>
  );
}
