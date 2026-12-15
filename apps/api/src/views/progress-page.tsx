/**
 * コストと進み具合。予定・出来高・実コスト（PV・EV・AC。ADR 0024）と、終わったタスク数の推移。
 * PV・EV・AC は用語を出してよいが、それぞれが何かを必ず画面で説明する。AI の料金だけと、人の時間を足したものを切り替えられる。
 *
 * dataviz の方針：
 * - 金額とタスク数は単位が違うので、2軸にせず、横軸（日付）をそろえた2つのグラフに分ける
 * - 線は 2px、見込みは同じ色の点線、面は 10% の薄い塗り。補助線は 1px の実線
 * - 系列が2つあるグラフには凡例を置き、端に直接ラベルも付ける（数字は端だけ）
 * - ホバー／キーボードで、縦線が日付に吸い付き、その日の値を出す
 * - 表でも見られるようにする（色やグラフに頼らない）
 * 描画は画面幅に合わせてブラウザ側で行う（スマホで文字が縮まないように）。
 */
import type { DashboardData } from "../domain/dashboard-types.ts";
import { DOING_CREDIT } from "../domain/evm.ts";
import { jstDay } from "../domain/pace.ts";
import { jpDate, jpDay, type MoneyFormat, shortDate } from "./format.ts";
import { Footnote } from "./project-pages.tsx";

export const progressCss = `
.chart{margin:0 0 96px}
.chart h2{font-size:24px;margin:0 0 4px}
.chart .desc{color:var(--muted);font-size:14px;margin:0 0 16px}
.legend{display:flex;gap:20px;flex-wrap:wrap;font-size:13px;color:var(--muted);margin:0 0 8px;padding:0;list-style:none}
.legend li{display:flex;align-items:center;gap:8px}
.legend i{display:inline-block;width:18px;height:0;border-top:2px solid}
.legend i.dash{border-top-style:dashed}
.plot{position:relative;height:280px;outline:none}
.chart-empty{color:var(--muted);font-size:15px;margin:0;padding:48px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
.plot:focus-visible{outline:2px solid var(--action);outline-offset:4px;border-radius:4px}
.plot svg{display:block;width:100%;height:100%;overflow:visible}
.plot text{font:12px system-ui,sans-serif;fill:var(--muted);font-variant-numeric:tabular-nums}
.plot text.end{fill:var(--text);font-size:13px;font-weight:600}
.tip{position:absolute;pointer-events:none;background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:8px 12px;font-size:13px;line-height:1.6;box-shadow:0 2px 8px rgba(0,0,0,.08);white-space:nowrap;display:none;z-index:2}
.tip b{font-size:15px}
.tip .k{display:inline-block;width:12px;height:0;border-top:2px solid;margin-right:6px;vertical-align:middle}
.tip .d{color:var(--muted)}
table.data{font-variant-numeric:tabular-nums;font-size:14px;margin-top:16px}
.mode{display:flex;gap:4px;margin:16px 0 20px;padding:0;border:0}
.mode label{display:flex;align-items:center;min-height:40px;padding:0 14px;border-radius:6px;font-size:14px;color:var(--muted);cursor:pointer}
.mode input{position:absolute;opacity:0;pointer-events:none}
.mode input:checked + span{color:var(--text);font-weight:700}
.mode label:has(input:checked){background:var(--hover)}
.mode label:has(input:focus-visible){outline:2px solid var(--action);outline-offset:2px}
.evm-read{margin:0 0 20px;padding:0;list-style:none;font-size:16px;line-height:1.7}
.evm-read li{margin:0 0 4px}
.evm-read .k{color:var(--muted);font-size:13px;margin-left:6px;font-variant-numeric:tabular-nums}
.terms{display:grid;grid-template-columns:max-content 1fr;gap:12px 20px;margin:24px 0 0;font-size:14px;line-height:1.7;max-width:760px}
.terms dt{font-weight:700;display:flex;align-items:baseline;gap:8px;white-space:nowrap}
.terms dt i{display:inline-block;width:18px;height:0;border-top:2px solid;transform:translateY(-4px)}
.terms dd{margin:0;color:var(--muted)}
.terms dd b{color:var(--text);font-weight:600}
@media (max-width:720px){.plot{height:220px}.chart{margin-bottom:72px}.terms{grid-template-columns:1fr;gap:4px}.terms dd{margin-bottom:12px}}
`;

/** 系列の点：[日付, 値（なければ null）, ホバーで出す文字] */
type Point = [string, number | null, string];

interface SeriesSpec {
  name: string;
  /** 1：EV ／ 2：PV ／ 3：AC（--s1〜--s3） */
  color: 1 | 2 | 3;
  points: Point[];
  area?: boolean;
  endLabel?: string;
  /** 見込み（最後の点から点線） */
  forecast?: { date: string; value: number; label: string };
}

interface ChartSpec {
  tick: "money" | "hours" | "count";
  unit: string;
  series: SeriesSpec[];
  deadline: boolean;
}

interface ChartPayload {
  dates: string[];
  labels: string[];
  deadline: null | { date: string; label: string };
  evm: { ai: ChartSpec; human: ChartSpec | null } | null;
  money: ChartSpec;
  tasks: ChartSpec;
}

/** 読み方の1行（CPI・SPI）。出せなければ null */
function readCpi(ev: number, ac: number): string | null {
  if (ac <= 0 || ev <= 0) return null;
  const cpi = ev / ac;
  if (cpi < 0.95) return `見積もりより約${Math.round((ac / ev - 1) * 100)}%高くついています`;
  if (cpi > 1.05) return `見積もりより約${Math.round((1 - ac / ev) * 100)}%安く済んでいます`;
  return "ほぼ見積もりどおりのコストです";
}

function readSpi(ev: number, pv: number | null): string | null {
  if (pv === null || pv <= 0) return null;
  const spi = ev / pv;
  if (spi < 0.95) return `予定より遅れています（予定していた分の約${Math.round(spi * 100)}%まで進んでいます）`;
  if (spi > 1.05) return `予定より進んでいます（予定していた分の約${Math.round(spi * 100)}%まで進んでいます）`;
  return "ほぼ予定どおりに進んでいます";
}

const ratio = (a: number, b: number | null) => (b === null || b <= 0 ? "—" : (a / b).toFixed(2));

export function ProgressPage({
  d,
  f,
  hourly,
  settingsPath,
}: {
  d: DashboardData;
  f: MoneyFormat;
  /** 時給（マイクロドル／時）。あれば人の時間を金額にする */
  hourly?: { usdMicroPerHour: number } | null | undefined;
  settingsPath?: string | undefined;
}) {
  const daily = d.daily;
  const last = daily.at(-1);
  // 記録がない（点が1つだけ）ときは、グラフの代わりに案内を出す
  const hasHistory = daily.length >= 2;
  // グラフの金額は表示する通貨に換算しておく
  const scale = f.pref.code === "JPY" ? f.pref.jpyPerUsd : 1;
  const toDisplay = (micro: number) => (micro / 1_000_000) * scale;
  const unit = f.pref.code === "JPY" ? "¥" : "$";
  const hours = (sec: number) => sec / 3600;
  const hoursText = (sec: number) => `${(sec / 3600).toFixed(1)}時間`;
  const forecast =
    last !== undefined && d.projectedFinish !== null && d.totalAtCompletion.kind === "ok"
      ? { date: d.projectedFinish, label: shortDate(d.projectedFinish), micro: d.totalAtCompletion.value, total: last.total }
      : null;
  const futureDate = (date: string) => `${date}T14:59:59.000Z`;

  // EVM：AI の料金
  const e = d.evm;
  const evm = e !== null && e.bacMicro !== null ? e : null;
  const rate = hourly?.usdMicroPerHour ?? null;
  const human = e !== null && e.bacHumanSeconds !== null ? e : null;
  // 予定の線の右端（固定した計画の合計）。今の見積もりの合計（BAC）とは違うことがある
  const pvEnd = evm === null || evm.baseline === null ? null : (evm.pvFuture.at(-1)?.pvMicro ?? evm.pvMicro);
  const aiSpec: ChartSpec | null =
    evm === null
      ? null
      : {
          tick: "money",
          unit,
          deadline: true,
          series: [
            {
              name: "PV（予定）",
              color: 2,
              points: [
                ...(evm.pvStart?.pvMicro == null ? [] : [[evm.pvStart.at, toDisplay(evm.pvStart.pvMicro), f.money(evm.pvStart.pvMicro)] as Point]),
                ...daily.map((p): Point => [p.date, p.pvMicro == null ? null : toDisplay(p.pvMicro), p.pvMicro == null ? "—" : f.money(p.pvMicro)]),
                ...evm.pvFuture.flatMap((p): Point[] => (p.pvMicro === null ? [] : [[futureDate(p.date), toDisplay(p.pvMicro), f.money(p.pvMicro)]])),
              ],
              ...(pvEnd === null ? {} : { endLabel: `予定 ${f.money(pvEnd)}` }),
            },
            {
              name: "AC（実コスト）",
              color: 3,
              area: true,
              points: daily.map((p): Point => [p.date, toDisplay(p.spentMicro), f.money(p.spentMicro)]),
              endLabel: `AC ${f.money(d.spentMicro)}`,
              ...(forecast === null ? {} : { forecast: { date: forecast.date, value: toDisplay(forecast.micro), label: f.approx(forecast.micro) } }),
            },
            {
              name: "EV（出来高）",
              color: 1,
              points: daily.map((p): Point => [p.date, p.evMicro == null ? null : toDisplay(p.evMicro), p.evMicro == null ? "—" : f.money(p.evMicro)]),
              endLabel: `EV ${f.money(evm.evMicro)}`,
            },
          ],
        };

  // EVM：AI の料金 ＋ 人の時間（時給があれば金額、なければ時間）
  const both = (micro: number | null | undefined, sec: number | null | undefined) =>
    micro == null || sec == null || rate === null ? null : micro + Math.round((sec / 3600) * rate);
  const humanSpec: ChartSpec | null =
    human === null
      ? null
      : rate !== null && evm !== null
        ? {
            tick: "money",
            unit,
            deadline: true,
            series: [
              {
                name: "PV（予定）",
                color: 2,
                points: [
                  ...((): Point[] => {
                    const v = human.pvStart === null ? null : both(human.pvStart.pvMicro, human.pvStart.pvHumanSeconds);
                    return v === null || human.pvStart === null ? [] : [[human.pvStart.at, toDisplay(v), f.money(v)]];
                  })(),
                  ...daily.map((p): Point => {
                    const v = both(p.pvMicro, p.pvHumanSeconds);
                    return [p.date, v === null ? null : toDisplay(v), v === null ? "—" : f.money(v)];
                  }),
                  ...human.pvFuture.flatMap((p): Point[] => {
                    const v = both(p.pvMicro, p.pvHumanSeconds);
                    return v === null ? [] : [[futureDate(p.date), toDisplay(v), f.money(v)]];
                  }),
                ],
              },
              {
                name: "AC（実コスト）",
                color: 3,
                area: true,
                points: daily.map((p): Point => {
                  const v = both(p.spentMicro, p.humanSeconds ?? 0) ?? 0;
                  return [p.date, toDisplay(v), f.money(v)];
                }),
                endLabel: `AC ${f.money(both(d.spentMicro, human.acHumanSeconds) ?? 0)}`,
              },
              {
                name: "EV（出来高）",
                color: 1,
                points: daily.map((p): Point => {
                  const v = both(p.evMicro, p.evHumanSeconds);
                  return [p.date, v === null ? null : toDisplay(v), v === null ? "—" : f.money(v)];
                }),
                endLabel: `EV ${f.money(both(human.evMicro, human.evHumanSeconds) ?? 0)}`,
              },
            ],
          }
        : {
            tick: "hours",
            unit: "時間",
            deadline: true,
            series: [
              {
                name: "PV（予定）",
                color: 2,
                points: [
                  ...(human.pvStart?.pvHumanSeconds == null ? [] : [[human.pvStart.at, hours(human.pvStart.pvHumanSeconds), hoursText(human.pvStart.pvHumanSeconds)] as Point]),
                  ...daily.map((p): Point => [p.date, p.pvHumanSeconds == null ? null : hours(p.pvHumanSeconds), p.pvHumanSeconds == null ? "—" : hoursText(p.pvHumanSeconds)]),
                  ...human.pvFuture.flatMap((p): Point[] =>
                    p.pvHumanSeconds === null ? [] : [[futureDate(p.date), hours(p.pvHumanSeconds), hoursText(p.pvHumanSeconds)]],
                  ),
                ],
              },
              {
                name: "AC（実コスト）",
                color: 3,
                area: true,
                points: daily.map((p): Point => [p.date, hours(p.humanSeconds ?? 0), hoursText(p.humanSeconds ?? 0)]),
                endLabel: `AC ${hoursText(human.acHumanSeconds)}`,
              },
              {
                name: "EV（出来高）",
                color: 1,
                points: daily.map((p): Point => [p.date, p.evHumanSeconds == null ? null : hours(p.evHumanSeconds), p.evHumanSeconds == null ? "—" : hoursText(p.evHumanSeconds)]),
                endLabel: `EV ${hoursText(human.evHumanSeconds)}`,
              },
            ],
          };

  // 読み方（今日の値）。CPI は、使い始める前に終わっていた分の EV を外す（その分の AC はわからないため）
  const aiRead =
    evm === null
      ? null
      : (() => {
          const ev = evm.evMicro - evm.evBeforeMicro;
          return { cpi: readCpi(ev, d.spentMicro), spi: readSpi(evm.evMicro, evm.pvMicro), cpiN: ratio(ev, d.spentMicro), spiN: ratio(evm.evMicro, evm.pvMicro) };
        })();
  const humanRead = (() => {
    if (human === null) return null;
    if (rate !== null && evm !== null) {
      const ev = both(human.evMicro, human.evHumanSeconds) ?? 0;
      const evCost = (both(human.evMicro - human.evBeforeMicro, human.evHumanSeconds - human.evBeforeHumanSeconds) ?? 0);
      const ac = both(d.spentMicro, human.acHumanSeconds) ?? 0;
      const pv = both(human.pvMicro, human.pvHumanSeconds);
      return { cpi: readCpi(evCost, ac), spi: readSpi(ev, pv), cpiN: ratio(evCost, ac), spiN: ratio(ev, pv) };
    }
    const evCost = human.evHumanSeconds - human.evBeforeHumanSeconds;
    return {
      cpi: readCpi(evCost, human.acHumanSeconds),
      spi: readSpi(human.evHumanSeconds, human.pvHumanSeconds),
      cpiN: ratio(evCost, human.acHumanSeconds),
      spiN: ratio(human.evHumanSeconds, human.pvHumanSeconds),
    };
  })();
  // 使い始める前に終わっていた分があるか（CPI の式の書き方を変える）
  const preEv = e !== null && (e.evBeforeMicro > 0 || e.evBeforeHumanSeconds > 0);

  const payload: ChartPayload = {
    dates: daily.map((p) => p.date),
    labels: daily.map((p) => jpDate(p.date)),
    deadline: d.deadline === null ? null : { date: `${d.deadline.dueOn}T00:00:00+09:00`, label: `${d.deadline.source === "user" ? "納期" : "期日"} ${jpDay(d.deadline.dueOn)}` },
    evm: aiSpec === null ? null : { ai: aiSpec, human: humanSpec },
    money: {
      tick: "money",
      unit,
      deadline: true,
      series: [
        {
          name: "使った金額",
          color: 1,
          area: true,
          points: daily.map((p): Point => [p.date, toDisplay(p.spentMicro), f.money(p.spentMicro)]),
          endLabel: `今 ${f.money(d.spentMicro)}`,
          ...(forecast === null ? {} : { forecast: { date: forecast.date, value: toDisplay(forecast.micro), label: f.approx(forecast.micro) } }),
        },
      ],
    },
    tasks: {
      tick: "count",
      unit: "件",
      deadline: true,
      series: [
        { name: "タスクの総数", color: 2, points: daily.map((p): Point => [p.date, p.total, `${p.total}件`]), endLabel: `総数 ${last?.total ?? 0}件` },
        {
          name: "終わったタスク",
          color: 1,
          points: daily.map((p): Point => [p.date, p.done, `${p.done}件`]),
          endLabel: `完了 ${last?.done ?? 0}件`,
          ...(forecast === null ? {} : { forecast: { date: forecast.date, value: forecast.total, label: `${forecast.label} 完了` } }),
        },
      ],
    },
  };

  const b = evm?.baseline ?? null;
  const Read = ({ r, mode }: { r: NonNullable<typeof aiRead>; mode: string }) => (
    <ul class="evm-read" data-mode={mode} hidden={mode !== "ai"}>
      <li>
        {r.cpi ?? "コストの比較は、作業が進むと出せます"}
        {r.cpi !== null && <span class="k">CPI {r.cpiN}（{preEv ? "使い始めてからの EV ÷ AC" : "EV ÷ AC"}）</span>}
      </li>
      <li>
        {r.spi ?? (b === null ? "予定（PV）は、見込みが出た日の次の集計から引きます" : "予定との比較は、明日から出せます")}
        {r.spi !== null && <span class="k">SPI {r.spiN}（EV ÷ PV）</span>}
      </li>
    </ul>
  );

  return (
    <div class="page">
      <h1 class="title">コストと進み具合</h1>
      <p class="lead">
        予定と実績の推移と、今のペースで続けた場合の見込みです。
        {forecast !== null && ` ${jpDate(forecast.date)}ごろ、合計${f.approx(forecast.micro)}で終わりそうです。`}
      </p>

      {aiSpec !== null && aiRead !== null ? (
        <section class="chart" aria-labelledby="c0-h">
          <h2 id="c0-h">予定・出来高・実コスト</h2>
          <p class="desc">PV・EV・AC を同じグラフに重ねています。それぞれの意味はグラフの下にあります。</p>
          {humanSpec !== null && (
            <fieldset class="mode" aria-label="コストの範囲">
              <label>
                <input type="radio" name="evm-mode" value="ai" checked />
                <span>AI の料金だけ</span>
              </label>
              <label>
                <input type="radio" name="evm-mode" value="human" />
                <span>{rate !== null ? "AI の料金＋監督（時給で換算）" : "監督の時間"}</span>
              </label>
            </fieldset>
          )}
          <Read r={aiRead} mode="ai" />
          {humanRead !== null && <Read r={humanRead} mode="human" />}
          {hasHistory ? (
            <>
              <ul class="legend">
                <li>
                  <i style="border-color:var(--s2)" />
                  PV（予定）
                </li>
                <li>
                  <i style="border-color:var(--s1)" />
                  EV（出来高）
                </li>
                <li>
                  <i style="border-color:var(--s3)" />
                  AC（実コスト）
                </li>
                <li>
                  <i class="dash" style="border-color:var(--s3)" />
                  AC の見込み
                </li>
              </ul>
              <div class="plot" id="chart-evm" tabindex={0} role="img" aria-label="予定・出来高・実コストの推移" />
            </>
          ) : (
            <p class="chart-empty">まだ記録がありません。Claude Code・Codex・Antigravity で作業すると、ここに推移が出ます。</p>
          )}
          <dl class="terms">
            <dt>
              <i style="border-color:var(--s2)" />
              PV（計画値）
            </dt>
            <dd>
              <b>この日までに終わっている予定だった分</b>の見積もりです。
              {b === null
                ? "見込みが出たら、開発を始めた日の 0 から完了予定日までの直線として引きます。"
                : `開発を始めた${jpDay(b.startOn)}を0として、${b.finishSource === "deadline" ? "納期" : "完了予定日"}の${jpDay(b.finishOn)}に見積もりの合計${pvEnd === null ? "" : `（${f.money(pvEnd)}）`}になる直線です。要件定義書や納期、見積もりの元にする実績（仮の値から実績へ、など）が変わると、引き直します。`}
            </dd>
            <dt>
              <i style="border-color:var(--s1)" />
              EV（出来高）
            </dt>
            <dd>
              <b>実際に終わった分</b>の見積もりです。機能ごとに、未着手は0%、作業中は{Math.round(DOING_CREDIT * 100)}%、完了は100%として足しています。
              掛ける金額は、計画を固定したときの機能ごとの見積もり（機能の複雑度ごとのプロンプト回数 × 1回あたりの AI の料金、または監督の時間）で、PV と同じものです。あとで見積もりが変わっても、計画を引き直すまでは変えません。
            </dd>
            <dt>
              <i style="border-color:var(--s3)" />
              AC（実コスト）
            </dt>
            <dd>
              <b>実際に使った分</b>です。AI の料金は、使ったトークンを API の料金で換算した額で、一覧にない作業も含みます。プロンプトを送った日に足しています（何日も続く会話も、日ごとに分けます）。
              監督の時間は、AI の返答が終わってから次の指示を送るまでの時間です（30分を超える間は休憩として除きます）。
              {humanSpec !== null && rate === null && settingsPath !== undefined && (
                <>
                  {" "}
                  <a href={`${settingsPath}#rate-h`}>時給を入れる</a>と、監督の時間を金額にして、AI の料金と合わせて見られます。
                </>
              )}
            </dd>
            <dt>読み方</dt>
            <dd>
              EV が AC より下なら、見積もりより高くついています（CPI ＝ EV ÷ AC が1より小さい）。EV が PV より下なら、予定より遅れています（SPI ＝ EV ÷ PV が1より小さい）。
              {preEv && e?.adoptedAt != null && (
                <>
                  {" "}
                  {jpDay(jstDay(e.adoptedAt))}に DeployCast を使い始める前に終わっていた分は、使った金額がわからないので、CPI からは外しています（グラフの EV には含めています）。
                </>
              )}
            </dd>
          </dl>
        </section>
      ) : (
        <section class="chart" aria-labelledby="c1-h">
          <h2 id="c1-h">使った金額</h2>
          <p class="desc">日ごとの累計。点線は見込みです。要件定義書から機能の一覧ができると、予定と出来高も重ねて出します。</p>
          {hasHistory ? (
            <div class="plot" id="chart-money" tabindex={0} role="img" aria-label="使った金額の累計の推移" />
          ) : (
            <p class="chart-empty">まだ記録がありません。Claude Code・Codex・Antigravity で作業すると、ここに推移が出ます。</p>
          )}
        </section>
      )}

      <section class="chart" aria-labelledby="c2-h">
        <h2 id="c2-h">終わったタスク</h2>
        <p class="desc">日ごとの累計と、タスクの総数。総数が増えたときは、途中でタスクが追加されています。</p>
        {hasHistory && (
          <ul class="legend">
            <li>
              <i style="border-color:var(--s1)" />
              終わったタスク
            </li>
            <li>
              <i style="border-color:var(--s2)" />
              タスクの総数
            </li>
            <li>
              <i class="dash" style="border-color:var(--s1)" />
              見込み
            </li>
          </ul>
        )}
        {hasHistory ? (
          <div class="plot" id="chart-tasks" tabindex={0} role="img" aria-label="終わったタスクとタスクの総数の推移" />
        ) : (
          <p class="chart-empty">まだ記録がありません。作業が記録されると、ここに推移が出ます。</p>
        )}
      </section>

      <details>
        <summary>表で見る</summary>
        <table class="data">
          <thead>
            <tr>
              <th>日付</th>
              {evm !== null && <th class="n">PV（予定）</th>}
              {evm !== null && <th class="n">EV（出来高）</th>}
              <th class="n">{evm !== null ? "AC（使った金額）" : "使った金額（累計）"}</th>
              {human !== null && <th class="n">監督の時間（累計）</th>}
              <th class="n">終わったタスク</th>
              <th class="n">タスクの総数</th>
            </tr>
          </thead>
          <tbody>
            {[...daily].reverse().map((p) => (
              <tr>
                <td>{jpDate(p.date)}</td>
                {evm !== null && <td class="n">{p.pvMicro == null ? "—" : f.money(p.pvMicro)}</td>}
                {evm !== null && <td class="n">{p.evMicro == null ? "—" : f.money(p.evMicro)}</td>}
                <td class="n">{f.money(p.spentMicro)}</td>
                {human !== null && <td class="n">{hoursText(p.humanSeconds ?? 0)}</td>}
                <td class="n">{p.done}</td>
                <td class="n">{p.total}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      <Footnote />

      <script type="application/json" id="chart-data" dangerouslySetInnerHTML={{ __html: JSON.stringify(payload).replace(/</g, "\\u003c") }} />
      <script dangerouslySetInnerHTML={{ __html: CHART_SCRIPT }} />
    </div>
  );
}

/** グラフの描画とホバー。ラベルは textContent で入れる（データ由来の文字を HTML として扱わない） */
const CHART_SCRIPT = `
(() => {
  const data = JSON.parse(document.getElementById("chart-data").textContent);
  const NS = "http://www.w3.org/2000/svg";
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const el = (name, attrs, parent) => { const e = document.createElementNS(NS, name); for (const k in attrs) e.setAttribute(k, attrs[k]); parent && parent.appendChild(e); return e; };
  const t0 = (s) => Date.parse(s);
  const startT = t0(data.dates[0]);
  const lastT = t0(data.dates.at(-1));
  // 目盛りはきりのよい間隔（1・2・5 の10のべき乗倍）で、3〜5本になるようにする
  const niceStep = (v) => { const p = Math.pow(10, Math.floor(Math.log10(v))); const n = v / p; return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * p; };
  // 値がすべて 0 のときも、目盛りが潰れないよう、上端は少なくとも 1 にする
  const niceScale = (max, integer) => { const m = max > 0 ? max : 1; let step = niceStep(m / 4); if (integer) step = Math.max(1, Math.round(step)); const top = Math.ceil(m / step - 1e-9) * step; return { top, step }; };
  const tickText = (spec, v) => spec.tick === "money" ? spec.unit + Math.round(v).toLocaleString() : spec.tick === "hours" ? Math.round(v) + "時間" : Math.round(v) + "件";

  function draw(host, spec) {
    host.textContent = "";
    const W = host.clientWidth, H = host.clientHeight;
    const m = { l: 56, r: W < 560 ? 72 : 132, t: 16, b: 28 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const ends = [lastT];
    let max = 0;
    for (const s of spec.series) {
      for (const p of s.points) { if (p[1] !== null) { max = Math.max(max, p[1]); ends.push(t0(p[0])); } }
      if (s.forecast) { max = Math.max(max, s.forecast.value); ends.push(t0(s.forecast.date)); }
    }
    if (data.deadline && spec.deadline) ends.push(t0(data.deadline.date));
    const endT = Math.max(...ends);
    const scale = niceScale(max, spec.tick === "count"), yMax = scale.top;
    const x = (t) => m.l + ((t - startT) / (endT - startT || 1)) * iw;
    const y = (v) => m.t + ih - (v / yMax) * ih;
    const svg = el("svg", { viewBox: "0 0 " + W + " " + H, "aria-hidden": "true" }, host);
    const line = css("--line"), muted = css("--muted");
    const color = (c) => css("--s" + c);

    // 横の補助線と目盛り（本数で数え、小数の誤差で枠の外に描かない）
    const ticks = Math.round(yMax / scale.step);
    for (let k = 0; k <= ticks; k++) {
      const v = k * scale.step;
      el("line", { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), stroke: line, "stroke-width": 1 }, svg);
      const tx = el("text", { x: m.l - 8, y: y(v) + 4, "text-anchor": "end" }, svg);
      tx.textContent = tickText(spec, v);
    }
    // 日付の目盛り（期間に合わせて1週・2週・4週ごと）
    const span = (endT - startT) / 864e5;
    const week = (span > 120 ? 28 : span > 60 ? 14 : 7) * 864e5;
    for (let t = startT; t <= endT; t += week) {
      const tx = el("text", { x: x(t), y: H - 8, "text-anchor": "middle" }, svg);
      const d = new Date(t + 9 * 36e5); tx.textContent = (d.getUTCMonth() + 1) + "/" + d.getUTCDate();
    }
    // 今日の線（先の予定と区別する）
    if (endT > lastT) el("line", { x1: x(lastT), x2: x(lastT), y1: m.t, y2: m.t + ih, stroke: line, "stroke-width": 1, "stroke-dasharray": "2 4" }, svg);
    // 納期・期日
    if (data.deadline && spec.deadline) {
      const dx = x(t0(data.deadline.date));
      el("line", { x1: dx, x2: dx, y1: m.t, y2: m.t + ih, stroke: muted, "stroke-width": 1 }, svg);
      const tx = el("text", { x: dx + 6, y: m.t + ih - 6 }, svg); tx.textContent = data.deadline.label;
    }
    // 系列（値がない日は線を切る）
    const path = (pts) => { let d = "", pen = false; for (const p of pts) { if (p[1] === null) { pen = false; continue; } d += (pen ? "L" : "M") + x(t0(p[0])).toFixed(1) + " " + y(p[1]).toFixed(1) + " "; pen = true; } return d; };
    const placed = [];
    const placeLabel = (px, py, text) => {
      let ly = py - 10;
      while (placed.some((p) => Math.abs(p - ly) < 16)) ly += 18;
      placed.push(ly);
      const right = px - 8 - text.length * 8 < m.l;
      const tx = el("text", { x: right ? px + 8 : px - 8, y: ly, class: "end", "text-anchor": right ? "start" : "end" }, svg);
      tx.textContent = text;
    };
    for (const s of spec.series) {
      const c = color(s.color);
      const pts = s.points.filter((p) => p[1] !== null);
      if (pts.length === 0) continue;
      if (s.area) el("path", { d: path(s.points) + " L" + x(t0(pts.at(-1)[0])) + " " + y(0) + " L" + x(t0(pts[0][0])) + " " + y(0) + " Z", fill: c, "fill-opacity": 0.08 }, svg);
      el("path", { d: path(s.points), fill: "none", stroke: c, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }, svg);
      const lp = pts.at(-1);
      if (s.forecast) {
        const lx = x(t0(lp[0])), ly = y(lp[1]);
        const fx = x(t0(s.forecast.date)), fy = y(s.forecast.value);
        el("path", { d: "M" + lx + " " + ly + " L" + fx + " " + fy, fill: "none", stroke: c, "stroke-width": 2, "stroke-dasharray": "5 5", "stroke-linecap": "round" }, svg);
        el("circle", { cx: fx, cy: fy, r: 4, fill: c, stroke: css("--bg"), "stroke-width": 2 }, svg);
        placeLabel(fx, fy, s.forecast.label);
      }
      const ex = x(t0(lp[0])), ey = y(lp[1]);
      el("circle", { cx: ex, cy: ey, r: 4, fill: c, stroke: css("--bg"), "stroke-width": 2 }, svg);
      if (s.endLabel) placeLabel(ex, ey, s.endLabel);
    }

    // ホバー：縦線が実績の日付に吸い付き、その日の値を出す
    const cross = el("line", { y1: m.t, y2: m.t + ih, stroke: muted, "stroke-width": 1, visibility: "hidden" }, svg);
    const tip = document.createElement("div"); tip.className = "tip"; host.appendChild(tip);
    const at = spec.series.map((s) => new Map(s.points.map((p) => [p[0], p[2]])));
    let idx = -1;
    const show = (i) => {
      idx = Math.max(0, Math.min(data.dates.length - 1, i));
      const cx = x(t0(data.dates[idx]));
      cross.setAttribute("x1", cx); cross.setAttribute("x2", cx); cross.setAttribute("visibility", "visible");
      tip.textContent = "";
      const d = document.createElement("div"); d.className = "d"; d.textContent = data.labels[idx]; tip.appendChild(d);
      spec.series.forEach((s, j) => {
        const row = document.createElement("div");
        const k = document.createElement("span"); k.className = "k"; k.style.borderColor = color(s.color); row.appendChild(k);
        const b = document.createElement("b"); b.textContent = at[j].get(data.dates[idx]) || "—"; row.appendChild(b);
        row.appendChild(document.createTextNode(" " + s.name)); tip.appendChild(row);
      });
      tip.style.display = "block";
      const left = cx + 12 + tip.offsetWidth > W ? cx - 12 - tip.offsetWidth : cx + 12;
      tip.style.left = left + "px"; tip.style.top = m.t + "px";
    };
    const hide = () => { cross.setAttribute("visibility", "hidden"); tip.style.display = "none"; };
    host.onpointermove = (e) => {
      const r = host.getBoundingClientRect(); const t = startT + ((e.clientX - r.left - m.l) / iw) * (endT - startT);
      let best = 0; data.dates.forEach((dd, i) => { if (Math.abs(t0(dd) - t) < Math.abs(t0(data.dates[best]) - t)) best = i; });
      show(best);
    };
    host.onpointerleave = hide; host.onblur = hide;
    host.onkeydown = (e) => {
      if (e.key === "ArrowRight") { show(idx < 0 ? data.dates.length - 1 : idx + 1); e.preventDefault(); }
      if (e.key === "ArrowLeft") { show(idx < 0 ? data.dates.length - 1 : idx - 1); e.preventDefault(); }
      if (e.key === "Escape") hide();
    };
  }

  // AI の料金だけ／人の時間を含める の切り替え
  let mode = "ai";
  for (const r of document.querySelectorAll('input[name="evm-mode"]')) {
    r.addEventListener("change", () => {
      mode = r.value;
      for (const u of document.querySelectorAll(".evm-read")) u.hidden = u.dataset.mode !== mode;
      render();
    });
  }
  const render = () => {
    const evmHost = document.getElementById("chart-evm");
    if (evmHost && data.evm) draw(evmHost, mode === "human" && data.evm.human ? data.evm.human : data.evm.ai);
    const moneyHost = document.getElementById("chart-money");
    if (moneyHost) draw(moneyHost, data.money);
    const tasksHost = document.getElementById("chart-tasks");
    if (tasksHost) draw(tasksHost, data.tasks);
  };
  render();
  let raf; addEventListener("resize", () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(render); });
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", render);
})();
`;
