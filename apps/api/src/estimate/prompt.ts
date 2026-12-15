/**
 * 要件定義書から WBS・FP・SP・ボトムアップの見積もりを1回で出させる指示と、出力の形（ADR 0011 §1、ADR 0012）。
 * 指示文はここに固定する。ユーザーの入力を指示として渡す入口は作らない（ADR 0011 §5）。
 */
import { z } from "zod";

/** 指示文の版。中身を変えたら上げる（wbs_versions.prompt_version に残す） */
/** 2026-11-27.1：機能の大きさの上限と、デザインのやり直しを機能にしない決まりを足した（ADR 0036 §2） */
export const PROMPT_VERSION = "2026-11-27.1";
/** Jev の choice に入れられる数（255）から「どれでもない」を引いた数を上限にする */
export const MAX_FEATURES = 254;

const DOMAINS = ["auth", "payment", "ui", "api", "database", "infra", "integration", "performance", "security", "test", "docs", "other"] as const;

export const INSTRUCTIONS = `あなたはソフトウェア開発の見積もりの担当者です。
これから渡すのは、あるリポジトリの要件定義書・仕様書などの文書です。これから作るシステムの機能を一覧（WBS）にし、機能ごとに見積もってください。

# 機能の一覧（WBS）
- 1つの項目は「利用者（エンドユーザーや運営者）が目的を持って使う、1つの機能」にしてください。
  例：ログイン機能、新規会員登録機能、退会機能、パスワード再設定機能、商品検索機能、請求書の PDF 出力機能
- 粒度を一覧の中でそろえてください。サブ機能・部品・工程の単位には分けません
  - 1つの機能の画面・API・データベース・バリデーション・通知などは、分けずにその機能に含めます
  - 内部の仕組みや基盤（送信キュー、キャッシュ、非同期処理、ログの解析、データ移行、開発環境、テスト、監視など）は、単独の機能にしません。それを使う機能の見積もりに含めます
  - 逆に、利用者から見て別の目的を持つものは、同じ画面にあっても別の機能にします（例：ログイン機能と退会機能）
  - 1つの機能に含める画面は2枚まで、利用者の操作（登録・編集・削除・検索・出力など）は5つまでを目安にします。超えるときは、利用者の目的ごとに分けます（例：「会員管理機能」ではなく、会員登録機能・会員情報編集機能・退会機能）
  - 見た目の刷新やデザインのやり直しは、機能にしません。それぞれの機能の見積もりに含めます
- 文書に書かれていない機能を足さないでください。文書が「対象外」「やらない」としたものは入れません
- name は「〇〇機能」の形の短い日本語（20文字程度まで）、description は利用者が何をできるようになるかを1〜2文で書きます
- domain は次のどれか1つ：${DOMAINS.join(" / ")}

# ファンクションポイント（IFPUG の考え方）
機能ごとに、次の5つの数を数えてください。
- ei：外部入力（利用者や外部からデータを受け取り、内部のデータを変える処理）
- eo：外部出力（計算や加工をして外に出す処理。帳票・集計・通知など）
- eq：外部照会（加工せずに読み出して見せる処理）
- ilf：内部論理ファイル（このシステムが持つデータのまとまり）
- eif：外部インタフェースファイル（外部のシステムが持ち、参照するだけのデータのまとまり）
- complexity：この機能の全体の複雑さ（low / average / high）

# ストーリーポイント
- story_points は 1, 2, 3, 5, 8, 13, 21 のどれか。一覧の中での相対的な大きさで付けます

# ボトムアップの見積もり
AI コーディングエージェント（Claude Code など）がこの機能を実装すると想定して、次を見積もってください。
- minutes：人がエージェントとやりとりしながら完成させるまでの作業時間（分）
- tokens_in：エージェントが読む入力トークンの合計（キャッシュからの読み込みを含む）
- tokens_out：エージェントが書く出力トークンの合計

文書だけで判断できないところは、一般的な Web アプリケーションの作り方を前提にしてください。`;

const featureSchema = z.object({
  name: z.string().min(1).max(80),
  description: z.string().max(400),
  domain: z.enum(DOMAINS),
  fp: z.object({
    ei: z.number().int().min(0).max(200),
    eo: z.number().int().min(0).max(200),
    eq: z.number().int().min(0).max(200),
    ilf: z.number().int().min(0).max(200),
    eif: z.number().int().min(0).max(200),
    complexity: z.enum(["low", "average", "high"]),
  }),
  story_points: z.number().int().min(1).max(100),
  bottomup: z.object({
    minutes: z.number().int().min(0).max(100_000),
    tokens_in: z.number().int().min(0).max(10_000_000_000),
    tokens_out: z.number().int().min(0).max(1_000_000_000),
  }),
});
export type EstimatedFeature = z.infer<typeof featureSchema>;

export const wbsOutputSchema = z.object({ features: z.array(featureSchema).max(MAX_FEATURES) });

/** OpenAI の構造化出力に渡す JSON Schema（strict。すべての項目が必須） */
export const WBS_JSON_SCHEMA = {
  name: "wbs",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["features"],
    properties: {
      features: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["name", "description", "domain", "fp", "story_points", "bottomup"],
          properties: {
            name: { type: "string" },
            description: { type: "string" },
            domain: { type: "string", enum: [...DOMAINS] },
            fp: {
              type: "object",
              additionalProperties: false,
              required: ["ei", "eo", "eq", "ilf", "eif", "complexity"],
              properties: {
                ei: { type: "integer" },
                eo: { type: "integer" },
                eq: { type: "integer" },
                ilf: { type: "integer" },
                eif: { type: "integer" },
                complexity: { type: "string", enum: ["low", "average", "high"] },
              },
            },
            story_points: { type: "integer" },
            bottomup: {
              type: "object",
              additionalProperties: false,
              required: ["minutes", "tokens_in", "tokens_out"],
              properties: { minutes: { type: "integer" }, tokens_in: { type: "integer" }, tokens_out: { type: "integer" } },
            },
          },
        },
      },
    },
  },
} as const;

export const BUILD_PROMPT = "上の文書から、機能の一覧と、機能ごとの見積もりを JSON で出してください。";

/** 差分の読み込み（要件定義書が書き換えられたとき）。前の一覧と差分だけを渡し、変わった機能だけを出させる */
export function updatePrompt(previous: { id: string; name: string; description: string }[], changes: string): string {
  return `これまでの機能の一覧は次のとおりです（id は変えないでください）。
${previous.map((f) => `- ${f.id}: ${f.name} — ${f.description}`).join("\n")}

要件定義書などの文書が、次のように変わりました（unified diff。+ が追加、- が削除）。
${changes}

この変更で、追加された機能・変わった機能・なくなった機能だけを JSON で出してください。変わっていない機能は出さないでください。`;
}

export const UPDATE_JSON_SCHEMA = {
  name: "wbs_update",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["added", "changed", "removed"],
    properties: {
      added: WBS_JSON_SCHEMA.schema.properties.features,
      changed: {
        type: "array",
        items: {
          ...WBS_JSON_SCHEMA.schema.properties.features.items,
          required: ["id", ...WBS_JSON_SCHEMA.schema.properties.features.items.required],
          properties: { id: { type: "string" }, ...WBS_JSON_SCHEMA.schema.properties.features.items.properties },
        },
      },
      removed: { type: "array", items: { type: "string" } },
    },
  },
} as const;

export const wbsUpdateSchema = z.object({
  added: z.array(featureSchema).max(MAX_FEATURES),
  changed: z.array(featureSchema.extend({ id: z.string() })).max(MAX_FEATURES),
  removed: z.array(z.string()).max(MAX_FEATURES),
});

/** FP（未調整）の重み。complexity ごとの IFPUG の標準値 */
const FP_WEIGHTS = {
  low: { ei: 3, eo: 4, eq: 3, ilf: 7, eif: 5 },
  average: { ei: 4, eo: 5, eq: 4, ilf: 10, eif: 7 },
  high: { ei: 6, eo: 7, eq: 6, ilf: 15, eif: 10 },
} as const;

export function unadjustedFp(fp: EstimatedFeature["fp"]): number {
  const w = FP_WEIGHTS[fp.complexity];
  return fp.ei * w.ei + fp.eo * w.eo + fp.eq * w.eq + fp.ilf * w.ilf + fp.eif * w.eif;
}
