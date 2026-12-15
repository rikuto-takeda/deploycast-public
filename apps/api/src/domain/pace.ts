/**
 * あと何日（ADR 0023）。残りの作業量 ÷ 進むペースで、完了予定日を出す。DB に触れない純粋な関数。AI は使わない。
 *
 * - 作業日：プロンプトかコミットが1件以上ある日（日本時間で区切る）
 * - ペース：直近8週間の、曜日ごとの「作業する確率」と「作業日1日あたりの時間」を学ぶ（入力はしてもらわない。ADR 0008）
 * - 残りの作業量：完了した機能が3件未満なら、機能の大きさ（複雑度ごとの X回 × 1回あたりの時間。ADR 0025）から。
 *   出せなければ WBS のボトムアップの見積もり（分）から。3件以上なら、これまでの「1作業日あたりの FP」から
 * - 完了予定日：明日から1日ずつ、その曜日の作業する確率を足していき、残りの作業日数に届いた日
 */

export const DAY_MS = 86_400_000;
/** 日付の区切り（日本時間） */
const JST_OFFSET_MS = 9 * 3600_000;
/** ペースを学ぶ期間 */
export const PACE_LEARN_DAYS = 56;
/** 学べるまでに要る、開始からの日数と作業日数 */
export const PACE_MIN_SPAN_DAYS = 7;
export const PACE_MIN_WORK_DAYS = 3;
/** 学べないときの前提：毎日、この時間だけ作業する */
export const ASSUMED_HOURS_PER_DAY = 2;
/** これまでのペースから出すのに要る、完了した機能の数 */
export const PACE_STAGE_MIN_DONE = 3;
/** 曜日ごとの時間を、その曜日だけで出すのに要る作業日数 */
const WEEKDAY_MIN_SAMPLES = 2;
/** これより先は出さない */
const MAX_CALENDAR_DAYS = 3 * 365;

/** 日本時間の日付（YYYY-MM-DD） */
export function jstDay(iso: string): string {
  return new Date(Date.parse(iso) + JST_OFFSET_MS).toISOString().slice(0, 10);
}

const dayMs = (date: string) => Date.parse(`${date}T00:00:00Z`);
const addDays = (date: string, n: number) => new Date(dayMs(date) + n * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((dayMs(to) - dayMs(from)) / DAY_MS);
const weekday = (date: string) => new Date(dayMs(date)).getUTCDay();

export interface WorkDay {
  /** 日本時間の日付 */
  date: string;
  /** その日に始まったセッションの作業時間の合計（秒） */
  activeSeconds: number;
}

export interface PaceProfile {
  /** false：記録が少なく、毎日 ASSUMED_HOURS_PER_DAY 時間作業する前提にした */
  learned: boolean;
  startDate: string | null;
  /** 開始日から今日までの作業日数 */
  workedDays: number;
  /** 作業頻度：作業日数 ÷ 開始日から今日までの日数（開始日がなければ null） */
  workFrequency: number | null;
  /** 曜日ごと（0：日曜）の作業する確率と、作業日1日あたりの時間 */
  weekdays: { p: number; hours: number }[];
  /** 作業日1日あたりの時間（全部の曜日の平均） */
  hoursPerWorkday: number;
}

/**
 * 何人かのアカウントのペースを、1つのリポジトリのペースに合わせる（ADR 0027）。学べた人だけを渡す。
 * 曜日ごとの作業する確率は「誰か1人でも作業する確率」、作業日1日あたりの時間は「作業する日の、全員の時間の期待値」
 */
export function combinePaces(profiles: readonly PaceProfile[]): PaceProfile | null {
  const learned = profiles.filter((p) => p.learned);
  if (learned.length === 0) return null;
  if (learned.length === 1) return learned[0] as PaceProfile;
  const weekdays = Array.from({ length: 7 }, (_, i) => {
    const slots = learned.map((p) => p.weekdays[i] as { p: number; hours: number });
    const p = 1 - slots.reduce((a, s) => a * (1 - s.p), 1);
    const expected = slots.reduce((a, s) => a + s.p * s.hours, 0);
    return { p, hours: p === 0 ? 0 : expected / p };
  });
  const pSum = weekdays.reduce((a, w) => a + w.p, 0);
  const startDate = learned.map((p) => p.startDate).filter((d): d is string => d !== null).sort()[0] ?? null;
  return {
    learned: true,
    startDate,
    workedDays: Math.max(...learned.map((p) => p.workedDays)),
    workFrequency: pSum / 7,
    weekdays,
    hoursPerWorkday: pSum === 0 ? ASSUMED_HOURS_PER_DAY : weekdays.reduce((a, w) => a + w.p * w.hours, 0) / pSum,
  };
}

/**
 * 画面に出す「週に約○日」。完了予定日と同じ、直近8週間の曜日ごとの作業する確率の合計。
 * 開始日からの作業頻度（workFrequency）は、作業しない日が続くほど下がり続けるので、表示には使わない
 */
export function daysPerWeek(weekdays: readonly { p: number }[]): number {
  return Math.max(1, Math.round(weekdays.reduce((a, w) => a + w.p, 0)));
}

/** 作業日の記録から、曜日ごとのペースを学ぶ */
export function learnPace(days: readonly WorkDay[], today: string): PaceProfile {
  const worked = [...days].filter((d) => d.date <= today).sort((a, b) => a.date.localeCompare(b.date));
  const startDate = worked[0]?.date ?? null;
  const span = startDate === null ? 0 : daysBetween(startDate, today) + 1;
  const workFrequency = startDate === null ? null : worked.length / span;
  const withTime = worked.filter((d) => d.activeSeconds > 0);
  const meanHours = withTime.length === 0 ? ASSUMED_HOURS_PER_DAY : withTime.reduce((a, d) => a + d.activeSeconds, 0) / withTime.length / 3600;
  const assumed = (hours: number): PaceProfile => ({
    learned: false,
    startDate,
    workedDays: worked.length,
    workFrequency,
    weekdays: Array.from({ length: 7 }, () => ({ p: 1, hours })),
    hoursPerWorkday: hours,
  });
  if (startDate === null || span < PACE_MIN_SPAN_DAYS || worked.length < PACE_MIN_WORK_DAYS) return assumed(ASSUMED_HOURS_PER_DAY);

  // 学ぶ期間：直近8週間（開始日が新しければ開始日から）。今日はまだ途中なので、作業した日だけ数える
  const from = [startDate, addDays(today, -PACE_LEARN_DAYS)].sort().at(-1) as string;
  const workedSet = new Map(worked.map((d) => [d.date, d.activeSeconds]));
  const slots = Array.from({ length: 7 }, () => ({ days: 0, worked: 0, seconds: 0, timed: 0 }));
  for (let d = from; d <= today; d = addDays(d, 1)) {
    const secs = workedSet.get(d);
    if (d === today && secs === undefined) continue;
    const s = slots[weekday(d)] as (typeof slots)[number];
    s.days += 1;
    if (secs === undefined) continue;
    s.worked += 1;
    if (secs > 0) {
      s.seconds += secs;
      s.timed += 1;
    }
  }
  return {
    learned: true,
    startDate,
    workedDays: worked.length,
    workFrequency,
    weekdays: slots.map((s) => ({
      p: s.days === 0 ? (workFrequency ?? 0) : s.worked / s.days,
      hours: s.timed >= WEEKDAY_MIN_SAMPLES ? s.seconds / s.timed / 3600 : meanHours,
    })),
    hoursPerWorkday: meanHours,
  };
}

export interface PaceFeature {
  done: boolean;
  /** FP（未調整）。なければ null */
  fp: number | null;
  /** WBS のボトムアップの見積もり（分）。なければ null */
  bottomupMinutes: number | null;
  /** プロンプト回数からの見積もりの作業時間（X回 ×（AI が動いた時間 ＋ 監督時間）。ADR 0025）。なければ null */
  estHours?: number | null;
}

export interface WorkRemaining {
  /** size：機能の大きさから ／ bottomup：ボトムアップの見積もり（分）から ／ pace：これまでのペースから */
  basis: "size" | "bottomup" | "pace";
  workDays: number;
  /** 残りの時間（pace では作業日数 × 作業日1日あたりの時間） */
  hours: number;
  doneFp: number;
  openFp: number;
  fpPerWorkday: number | null;
}

const mean = (xs: number[]) => (xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length);

/** 残りの作業量。出せなければ null */
export function remainingWork(features: readonly PaceFeature[], profile: PaceProfile): WorkRemaining | null {
  const open = features.filter((f) => !f.done);
  const done = features.filter((f) => f.done);
  // FP がない機能は、ほかの機能の FP の平均で数える
  const avgFp = mean(features.flatMap((f) => (f.fp !== null && f.fp > 0 ? [f.fp] : [])));
  const fpOf = (f: PaceFeature) => (f.fp !== null && f.fp > 0 ? f.fp : avgFp);
  const sumFp = (xs: PaceFeature[]) => (avgFp === null ? 0 : xs.reduce((a, f) => a + (fpOf(f) ?? 0), 0));
  const doneFp = sumFp(done);
  const openFp = sumFp(open);
  const base = { doneFp, openFp };

  if (open.length === 0) return { basis: done.length >= PACE_STAGE_MIN_DONE ? "pace" : "size", workDays: 0, hours: 0, ...base, fpPerWorkday: null };

  // 段階2：これまでのペースから
  if (done.length >= PACE_STAGE_MIN_DONE && doneFp > 0 && profile.workedDays > 0) {
    const fpPerWorkday = doneFp / profile.workedDays;
    const workDays = openFp / fpPerWorkday;
    return { basis: "pace", workDays, hours: workDays * profile.hoursPerWorkday, ...base, fpPerWorkday };
  }
  // 段階1：機能の大きさから
  let hours: number | null = null;
  let basis: WorkRemaining["basis"] = "size";
  if (open.every((f) => f.estHours != null)) {
    hours = open.reduce((a, f) => a + (f.estHours ?? 0), 0);
  } else {
    const avgMin = mean(features.flatMap((f) => (f.bottomupMinutes !== null && f.bottomupMinutes > 0 ? [f.bottomupMinutes] : [])));
    if (avgMin !== null) {
      basis = "bottomup";
      hours = open.reduce((a, f) => a + (f.bottomupMinutes !== null && f.bottomupMinutes > 0 ? f.bottomupMinutes : avgMin), 0) / 60;
    }
  }
  if (hours === null || profile.hoursPerWorkday <= 0) return null;
  return { basis, workDays: hours / profile.hoursPerWorkday, hours, ...base, fpPerWorkday: null };
}

/** 完了予定日。明日から1日ずつ、その曜日の作業する確率を足す。出せなければ null */
export function projectFinish(workDays: number, profile: PaceProfile, today: string): { finishOn: string; calendarDays: number } | null {
  if (workDays <= 0) return { finishOn: today, calendarDays: 0 };
  if (profile.weekdays.every((w) => w.p <= 0)) return null;
  let acc = 0;
  for (let n = 1; n <= MAX_CALENDAR_DAYS; n++) {
    const d = addDays(today, n);
    acc += profile.weekdays[weekday(d)]?.p ?? 0;
    if (acc >= workDays - 1e-9) return { finishOn: d, calendarDays: n };
  }
  return null;
}

export interface DeadlineOutlook {
  outlook: "on_track" | "behind";
  /** 間に合うとき：納期までの余裕（日） */
  slackDays: number | null;
  /** 遅れるとき：遅れる日数 */
  lateDays: number | null;
  /** 遅れるとき：間に合わせるのに要る、週あたりの作業日数（1〜7）。毎日でも足りなければ null */
  neededDaysPerWeek: number | null;
}

/** 納期（日本時間の日付）と比べる */
export function compareDeadline(finishOn: string, workDays: number, dueOn: string, today: string): DeadlineOutlook {
  if (finishOn <= dueOn) return { outlook: "on_track", slackDays: daysBetween(finishOn, dueOn), lateDays: null, neededDaysPerWeek: null };
  const left = daysBetween(today, dueOn);
  const perWeek = left <= 0 ? Number.POSITIVE_INFINITY : Math.max(1, Math.ceil((workDays / left) * 7 - 1e-9));
  return { outlook: "behind", slackDays: null, lateDays: daysBetween(dueOn, finishOn), neededDaysPerWeek: perWeek > 7 ? null : perWeek };
}
