/**
 * 登録時のアンケート（ADR 0016）。見積もりの研究で、人による違い（経験・慣れ）を説明するために使う。
 * 最初に必ず答えてもらう（ADR 0016。ADR 0008 の「入力しなくても動く」の例外）。答えたら、もう出さない。
 * skipped は、必須にする前（2026-10-08）の「答えずに進む」の記録。今は入らない。
 * 聞くのは最初のログインのときと、質問を足したときの聞き直しだけ（設定の画面には出さない。2026-10-10）。上書きせず1行ずつ足すので、いつ変わったかが残る。
 * 質問を足したとき（版 .2：エンジニア歴・開発AIの課金方式）は、足した質問に答えていない人に、次のログインで1回だけ聞き直す（前の答えは入れておく）
 */
import { first, run } from "../db.ts";

/** 選択肢や聞き方を変えたら上げる */
export const SURVEY_VERSION = "2026-10-08.2";

export const SURVEY_QUESTIONS = [
  {
    name: "role",
    label: "立場",
    options: [
      { value: "student", label: "学生" },
      { value: "junior", label: "新人" },
      { value: "mid", label: "中堅" },
      { value: "senior", label: "シニア" },
    ],
  },
  {
    name: "engineer_years",
    label: "エンジニア歴（仕事・学習を含めてコードを書いてきた年数）",
    options: [
      { value: "lt_1y", label: "1年未満" },
      { value: "1_3y", label: "1〜3年" },
      { value: "3_10y", label: "3〜10年" },
      { value: "gt_10y", label: "10年以上" },
    ],
  },
  {
    name: "ai_tool_experience",
    label: "AIコーディングツールの使用歴",
    options: [
      { value: "lt_6m", label: "半年未満" },
      { value: "6m_1y", label: "半年〜1年" },
      { value: "gt_1y", label: "1年以上" },
    ],
  },
  {
    name: "stack_familiarity",
    label: "ふだん使う言語・フレームワークへの慣れ",
    options: [
      { value: "new", label: "初めて" },
      { value: "experienced", label: "経験あり" },
      { value: "expert", label: "得意" },
    ],
  },
  {
    name: "ai_billing",
    label: "開発に使う AI の支払い方",
    options: [
      { value: "subscription", label: "サブスク", note: "Claude Pro・Max、ChatGPT Plus・Pro など定額" },
      { value: "api", label: "API", note: "使った分だけの従量課金" },
      { value: "both", label: "両方" },
    ],
  },
] as const;

export type SurveyField = (typeof SURVEY_QUESTIONS)[number]["name"];
export type SurveyAnswers = Record<SurveyField, string>;

/** フォームの値を検証する。1つでも欠けていたり、選択肢にない値なら null */
export function parseSurvey(form: Record<string, unknown>): SurveyAnswers | null {
  const out: Partial<SurveyAnswers> = {};
  for (const q of SURVEY_QUESTIONS) {
    const v = form[q.name];
    if (typeof v !== "string" || !q.options.some((o) => o.value === v)) return null;
    out[q.name] = v;
  }
  return out as SurveyAnswers;
}

export async function saveSurvey(db: D1Database, userId: string, answers: SurveyAnswers, now: string): Promise<void> {
  await run(
    db,
    `INSERT OR REPLACE INTO user_surveys (user_id, survey_version, role, ai_tool_experience, stack_familiarity, engineer_years, ai_billing, skipped, answered_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    userId,
    SURVEY_VERSION,
    answers.role,
    answers.ai_tool_experience,
    answers.stack_familiarity,
    answers.engineer_years,
    answers.ai_billing,
    0,
    now,
  );
}

/** 今の質問にすべて答えたことがある（答えずに進んだ古い記録と、質問を足す前の答えは数えない） */
export async function hasAnswered(db: D1Database, userId: string): Promise<boolean> {
  return (
    (await first<{ n: number }>(
      db,
      "SELECT 1 AS n FROM user_surveys WHERE user_id = ? AND skipped = 0 AND engineer_years IS NOT NULL AND ai_billing IS NOT NULL LIMIT 1",
      userId,
    )) !== null
  );
}

/** 最後の答え（設定の画面と、質問を足したときの聞き直しで、前の答えを入れておく）。答えていなければ null */
export async function latestSurvey(db: D1Database, userId: string): Promise<{ values: Partial<SurveyAnswers>; answeredAt: string } | null> {
  const r = await first<Record<SurveyField, string | null> & { answered_at: string }>(
    db,
    `SELECT role, ai_tool_experience, stack_familiarity, engineer_years, ai_billing, answered_at FROM user_surveys
      WHERE user_id = ? AND skipped = 0 ORDER BY answered_at DESC LIMIT 1`,
    userId,
  );
  if (r === null) return null;
  const values: Partial<SurveyAnswers> = {};
  for (const q of SURVEY_QUESTIONS) {
    const v = r[q.name];
    if (v != null) values[q.name] = v;
  }
  return { values, answeredAt: r.answered_at };
}

/** 利用規約に同意したことがある。同意は最初の1回だけで、規約の版が変わっても求め直さない（ADR 0016） */
export async function acceptedTerms(db: D1Database, userId: string): Promise<boolean> {
  return (await first<{ n: number }>(db, "SELECT 1 AS n FROM terms_acceptances WHERE user_id = ? LIMIT 1", userId)) !== null;
}

export async function acceptTerms(db: D1Database, userId: string, version: string, now: string): Promise<void> {
  await run(db, "INSERT OR IGNORE INTO terms_acceptances (user_id, terms_version, accepted_at) VALUES (?, ?, ?)", userId, version, now);
}

/** ログインの後に、登録時のページ（/welcome）を出すか：アンケートにまだ答えていないか、利用規約に同意していない */
export async function needsWelcome(db: D1Database, userId: string): Promise<boolean> {
  return !(await hasAnswered(db, userId)) || !(await acceptedTerms(db, userId));
}
