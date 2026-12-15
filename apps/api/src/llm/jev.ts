/**
 * Issue・PR と機能の対応づけ（ADR 0011 §2）。TypeSafe AI の Jev に `choice` の質問で聞く。
 * タイトル・本文はこの呼び出しのためだけに使い、保存しない（ADR 0001）。
 * プロンプトの分類（ADR 0015）も同じ Jev に聞く。
 */
import { DOMAINS, PROMPT_INTENTS, type PromptIntent, TASK_TYPES } from "@deploycast/shared";

/** 種類と分野の分類（フェーズ5）。選択肢と説明を変えたら版を上げる */
export const JEV_CLASSIFY_VERSION = "jev-classify-1";

const TASK_TYPE_CRITERIA: Record<(typeof TASK_TYPES)[number], string> = {
  bug: "不具合の修正",
  feature: "新しい機能の追加・機能の拡張",
  refactor: "動きを変えない作り直し・整理",
  docs: "ドキュメントだけの変更",
  test: "テストだけの追加・変更",
  chore: "依存の更新・設定・ビルドなどの雑務",
  other: "どれにも当てはまらない",
};

const DOMAIN_CRITERIA: Record<(typeof DOMAINS)[number], string> = {
  auth: "認証・権限（ログイン、会員登録、権限の管理など）",
  payment: "決済・課金",
  ui: "UI・画面",
  api: "API・バックエンドの処理",
  database: "データベース・データ移行",
  infra: "インフラ・CI/CD・デプロイ",
  integration: "外部サービスとの連携",
  performance: "パフォーマンス",
  security: "セキュリティ",
  test: "テスト",
  docs: "ドキュメント",
  other: "その他",
};

const SYSTEMONE_URL = "https://api.typesafe.ai/v1/systemone";
export const LINK_MODEL = "jev-latest";
/** 1つの choice に入れられる選択肢の上限（255）から、「どの機能でもない」の1つを引いた数 */
export const MAX_FEATURES_PER_QUESTION = 254;
export const NONE_OPTION = "none";

export interface FeatureOption {
  /** 選択肢の名前（機能の ID） */
  key: string;
  /** 機能の名前と説明 */
  description: string;
}

/** Jev に渡す作業の中身。Issue・PR はタイトルと本文、コミットはメッセージと変更したファイル、ブランチは名前 */
export type LinkState = Record<string, string | string[]>;

/** ファイルごとの機能の判定（ADR 0030 §2）。質問の文と選択肢を変えたら版を上げる */
export const JEV_SPLIT_VERSION = "jev-split-1";

/**
 * files：コミットで変更したファイルのパス。ファイルごとに、どの機能のためのものかも聞く（ADR 0030 §2）。
 * パスはこの呼び出しのためだけに使い、保存しない
 */
export function buildLinkRequest(task: LinkState, features: FeatureOption[], withFinishing = false, classify = false, files: readonly string[] = []): Record<string, unknown> {
  if (features.length > MAX_FEATURES_PER_QUESTION) throw new Error("too many features for one choice question");
  const criteria: Record<string, string> = {};
  for (const f of features) criteria[f.key] = f.description;
  criteria[NONE_OPTION] = "どの機能にも当てはまらない（一覧にない作業）";
  return {
    model: LINK_MODEL,
    state: task,
    questions: {
      feature: {
        type: "choice",
        instructions: "この作業は、どの機能を作る（直す）ためのものですか。一番近いものを1つ選んでください。",
        criteria,
      },
      ...(withFinishing
        ? {
            finishing: {
              type: "noul",
              instructions: "この作業は、機能の仕上げ・完成を示していますか（実装の完了、最後の修正、仕上げのテストなど）。",
              criteria: { true: "機能を完成させる・仕上げる作業", false: "途中の作業、または着手したばかりの作業" },
            },
          }
        : {}),
      ...Object.fromEntries(
        files.map((f, i) => [
          `file_${i}`,
          {
            type: "choice",
            instructions: `この作業で変更したファイル「${f}」は、どの機能を作る（直す）ためのものですか。一番近いものを1つ選んでください。複数の機能に共通の土台・設定・文書なら、どの機能にも当てはまらないを選んでください。`,
            criteria,
          },
        ]),
      ),
      // 種類と分野も同じ呼び出しで聞く（入力は同じなので、費用はほとんど増えない）
      ...(classify
        ? {
            task_type: { type: "choice", instructions: "この作業の種類はどれですか。", criteria: TASK_TYPE_CRITERIA },
            domain: { type: "choice", instructions: "この作業はシステムのどの分野のものですか。", criteria: DOMAIN_CRITERIA },
          }
        : {}),
    },
  };
}

export interface LinkResult {
  /** 応答に返る実際の版（jev-1.13.0 など） */
  modelId: string;
  /** 機能の ID。どれにも当てはまらなければ null */
  featureKey: string | null;
  confidence: number;
  /** 仕上げらしさ（withFinishing のときだけ。0〜1） */
  finishing: number | null;
  /** 種類と分野（classify のときだけ） */
  taskType: { value: string; confidence: number } | null;
  domain: { value: string; confidence: number } | null;
  /** ファイルごとの機能（files の順。どれにも当てはまらなければ null。答えがなければ undefined） */
  fileKeys: (string | null | undefined)[];
  inputTokens: number;
  /** Jev は入力 $0.042 / 100万トークン（1トークン 0.042 マイクロドル）、出力は無料。2026-10-08 確認 */
  costMicro: number;
}

interface SystemOneBody {
  model?: string;
  answers?: Record<string, { choice?: string; confidence?: number } | undefined> & {
    feature?: { choice?: string; confidence?: number };
    finishing?: { noul?: number };
    task_type?: { choice?: string; confidence?: number };
    domain?: { choice?: string; confidence?: number };
  };
  usage?: { input_tokens?: number; output_tokens?: number };
}

/** 選択肢にある答えだけを受け取る */
function pick(a: { choice?: string; confidence?: number } | undefined, allowed: readonly string[]): { value: string; confidence: number } | null {
  return a?.choice !== undefined && allowed.includes(a.choice) ? { value: a.choice, confidence: a.confidence ?? 0 } : null;
}

export class JevError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function linkToFeature(
  apiKey: string,
  task: LinkState,
  features: FeatureOption[],
  withFinishing = false,
  classify = false,
  files: readonly string[] = [],
): Promise<LinkResult> {
  if ((apiKey ?? "") === "") throw new JevError(0, "TYPESAFE_API_KEY is not set");
  const res = await fetch(SYSTEMONE_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify(buildLinkRequest(task, features, withFinishing, classify, files)),
  });
  if (!res.ok) throw new JevError(res.status, `Jev failed: ${res.status}`);
  const body = (await res.json()) as SystemOneBody;
  const choice = body.answers?.feature?.choice ?? NONE_OPTION;
  const inputTokens = body.usage?.input_tokens ?? 0;
  return {
    modelId: body.model ?? LINK_MODEL,
    featureKey: choice === NONE_OPTION ? null : choice,
    confidence: body.answers?.feature?.confidence ?? 0,
    finishing: body.answers?.finishing?.noul ?? null,
    taskType: pick(body.answers?.task_type, TASK_TYPES),
    domain: pick(body.answers?.domain, DOMAINS),
    fileKeys: files.map((_, i) => {
      const c = body.answers?.[`file_${i}`]?.choice;
      if (c === undefined) return undefined;
      return c === NONE_OPTION || !features.some((f) => f.key === c) ? null : c;
    }),
    inputTokens,
    costMicro: Math.round(inputTokens * 0.042),
  };
}

/** プロンプトの分類（ADR 0015）。選択肢と説明を変えたら版を上げる */
export const INTENT_PROMPT_VERSION = "jev-intent-1";

const INTENT_CRITERIA: Record<PromptIntent, string> = {
  new: "新しい作業の指示。まだ作っていないものを作る・足す・調べる",
  human_fix: "直前に AI が作ったものを人が却下し、直させる指示（動かない・違う・エラーが出る・直して など）",
  spec_change: "作るものの仕様・要件そのものを変える指示（考えが変わった・要件が変わった。AI の誤りを直すのではない）",
  other: "どれにも当てはまらない（質問、確認、雑談、作業と関係ない指示など）",
};

export function buildIntentRequest(text: string): Record<string, unknown> {
  return {
    model: LINK_MODEL,
    state: { prompt: text },
    questions: {
      intent: {
        type: "choice",
        instructions: "これは AI コーディングエージェントへの開発者の指示です。どの種類の指示ですか。一番近いものを1つ選んでください。",
        criteria: INTENT_CRITERIA,
      },
    },
  };
}

export interface IntentResult {
  modelId: string;
  intent: PromptIntent;
  confidence: number;
  inputTokens: number;
  costMicro: number;
}

/** 文章はこの呼び出しのためだけに使い、保存もログへの出力もしない */
export async function classifyIntent(apiKey: string, text: string): Promise<IntentResult> {
  if ((apiKey ?? "") === "") throw new JevError(0, "TYPESAFE_API_KEY is not set");
  const res = await fetch(SYSTEMONE_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify(buildIntentRequest(text)),
  });
  if (!res.ok) throw new JevError(res.status, `Jev failed: ${res.status}`);
  const body = (await res.json()) as { model?: string; answers?: { intent?: { choice?: string; confidence?: number } }; usage?: { input_tokens?: number } };
  const choice = body.answers?.intent?.choice;
  const inputTokens = body.usage?.input_tokens ?? 0;
  return {
    modelId: body.model ?? LINK_MODEL,
    intent: (PROMPT_INTENTS as readonly string[]).includes(choice ?? "") ? (choice as PromptIntent) : "other",
    confidence: body.answers?.intent?.confidence ?? 0,
    inputTokens,
    costMicro: Math.round(inputTokens * 0.042),
  };
}
