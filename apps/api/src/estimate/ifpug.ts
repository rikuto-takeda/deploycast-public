/**
 * FP を IFPUG の手順に沿って数え直すための指示・出力の形・計算（ADR 0035）。
 * AI には要素（データ機能・トランザクション機能）と DET・RET・FTR の数だけを出させ、複雑さと調整前 FP はコードが決める。
 * これまでの FP（WBS を作る呼び出しの中で、機能ごとに出させている一括方式。prompt.ts）は変えない。
 */
import { z } from "zod";

/** 方式の版。指示・表・割り当ての決まりを変えたら上げる（fp_measurements.method_version に残す） */
/** ifpug-2026-11-27.1：機能ごとの画面の数と見た目の作り込みの度合いも出す（ADR 0036 §3）。FP の数え方は前の版と同じ */
export const IFPUG_METHOD_VERSION = "ifpug-2026-11-27.1";

export const IFPUG_INSTRUCTIONS = `あなたは IFPUG（International Function Point Users Group）の計測マニュアルに沿ってファンクションポイントを数える担当者です。
これから、あるシステムの要件定義書・仕様書などの文書と、その文書から作った機能の一覧（id・名前・説明）を渡します。
機能の一覧は変えずに、次の手順で調整前ファンクションポイントの要素を洗い出してください。複雑さと点数はこちらで計算するので、数だけを出してください。

# 手順1：データ機能（アプリケーション全体で1回だけ数える）
- 利用者から見たデータのまとまり（論理的なまとまり）を洗い出します。データベースの表の数ではありません
  - ILF（内部論理ファイル）：このシステムが作る・変える・消すデータのまとまり
  - EIF（外部インタフェースファイル）：ほかのシステムが持ち、このシステムは参照するだけのデータのまとまり
- 同じデータのまとまりは、いくつの機能で使っていても1回だけ出してください
- 設定値やコードの一覧など、利用者が意識しない技術的なデータは数えません
- det：利用者が識別できる、繰り返さない項目の数（1以上）
- ret：そのまとまりの中の、利用者が識別できる下位のまとまりの数（1以上）
- feature_id：そのデータを主に作る・変える機能（EIF は主に参照する機能）の id を1つだけ

# 手順2：トランザクション機能（機能ごとに数える）
- 素過程（利用者にとって意味のある最小の処理で、それだけで完結し、終わったときにデータが正しい状態になるもの）を洗い出します
  - EI（外部入力）：外からデータや指示を受け取り、ILF を作る・変える・消す、またはシステムの振る舞いを変える処理
  - EO（外部出力）：計算・加工したデータ（合計・派生した値など）を外に出す、または出すときに ILF を変える処理。帳票・集計・通知など
  - EQ（外部照会）：計算や加工をせずに、ILF・EIF のデータを読み出して外に出す処理
- 同じ処理は1回だけ数えます。同じ処理が複数の画面にあっても1回です
- メニュー・画面の遷移・見た目の作り込み・デザインの変更は数えません
- det：その処理で境界を越える、利用者が識別できる項目の数（入力欄・表示項目に、操作のボタンとメッセージを1つずつ加える。1以上）
- ftr：その処理が読む・変える ILF と EIF の数（0以上）
- feature_id：その処理が属する機能の id を1つだけ

# 手順3：機能ごとの画面と見た目（FP には入れない）
渡した機能の一覧のすべての機能について、1つずつ出してください。
- screens：その機能で利用者が使う画面の数（0以上。画面のない処理は0）。同じ画面を複数の機能で使うときは、それぞれの機能で数えます
- design_level：見た目の作り込みの度合い
  - standard：ふつうの業務画面。一般的な部品と配置で足りる
  - high：作り込みが求められる。ブランドに合わせたデザイン、動き（アニメーション）、細かい見た目の指定、ランディングページ・紹介ページなど
- 文書に見た目の指定がなければ standard にします

# 共通
- name は要素の短い名前（日本語。20文字程度まで）
- 文書に書かれていないものを足さないでください。文書だけで判断できない項目の数は、一般的な Web アプリケーションの作り方を前提にしてください
- feature_id には、渡した一覧にある id だけを使ってください`;

/** 数え直しの指示。機能の一覧（id・名前・説明）を渡し、一覧は変えさせない */
export function ifpugPrompt(features: { id: string; name: string; description: string }[]): string {
  return `機能の一覧は次のとおりです（id は変えないでください）。
${features.map((f) => `- ${f.id}: ${f.name} — ${f.description}`).join("\n")}

上の文書と機能の一覧から、データ機能・トランザクション機能と、機能ごとの画面の数・見た目の作り込みの度合いを JSON で出してください。`;
}

const count = (max: number) => z.number().int().min(0).max(max);

export const ifpugOutputSchema = z.object({
  data_functions: z
    .array(z.object({ name: z.string().max(80), type: z.enum(["ILF", "EIF"]), det: count(1000), ret: count(100), feature_id: z.string() }))
    .max(1000),
  transactions: z
    .array(z.object({ name: z.string().max(80), type: z.enum(["EI", "EO", "EQ"]), det: count(1000), ftr: count(100), feature_id: z.string() }))
    .max(3000),
  features: z.array(z.object({ feature_id: z.string(), screens: count(100), design_level: z.enum(["standard", "high"]) })).max(1000),
});
export type IfpugOutput = z.infer<typeof ifpugOutputSchema>;

/** OpenAI の構造化出力に渡す JSON Schema（strict。すべての項目が必須） */
export const IFPUG_JSON_SCHEMA = {
  name: "ifpug_fp",
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["data_functions", "transactions", "features"],
    properties: {
      data_functions: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["name", "type", "det", "ret", "feature_id"],
          properties: {
            name: { type: "string" },
            type: { type: "string", enum: ["ILF", "EIF"] },
            det: { type: "integer" },
            ret: { type: "integer" },
            feature_id: { type: "string" },
          },
        },
      },
      transactions: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["name", "type", "det", "ftr", "feature_id"],
          properties: {
            name: { type: "string" },
            type: { type: "string", enum: ["EI", "EO", "EQ"] },
            det: { type: "integer" },
            ftr: { type: "integer" },
            feature_id: { type: "string" },
          },
        },
      },
      features: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["feature_id", "screens", "design_level"],
          properties: {
            feature_id: { type: "string" },
            screens: { type: "integer" },
            design_level: { type: "string", enum: ["standard", "high"] },
          },
        },
      },
    },
  },
} as const;

export type Complexity = "low" | "average" | "high";
const GRID: Complexity[][] = [
  ["low", "low", "average"],
  ["low", "average", "high"],
  ["average", "high", "high"],
];

/** 3段に分ける（境目は IFPUG の表の各段の上限） */
const band = (n: number, first: number, second: number): number => (n <= first ? 0 : n <= second ? 1 : 2);

/** データ機能（ILF・EIF）の複雑さ。行は RET（1 / 2〜5 / 6以上）、列は DET（1〜19 / 20〜50 / 51以上） */
export function dataComplexity(det: number, ret: number): Complexity {
  return GRID[band(Math.max(1, ret), 1, 5)]?.[band(Math.max(1, det), 19, 50)] ?? "low";
}

/** EI の複雑さ。行は FTR（0〜1 / 2 / 3以上）、列は DET（1〜4 / 5〜15 / 16以上） */
export function eiComplexity(det: number, ftr: number): Complexity {
  return GRID[band(ftr, 1, 2)]?.[band(Math.max(1, det), 4, 15)] ?? "low";
}

/** EO・EQ の複雑さ。行は FTR（0〜1 / 2〜3 / 4以上）、列は DET（1〜5 / 6〜19 / 20以上） */
export function eoEqComplexity(det: number, ftr: number): Complexity {
  return GRID[band(ftr, 1, 3)]?.[band(Math.max(1, det), 5, 19)] ?? "low";
}

/** IFPUG の標準の重み */
export const IFPUG_WEIGHTS = {
  EI: { low: 3, average: 4, high: 6 },
  EO: { low: 4, average: 5, high: 7 },
  EQ: { low: 3, average: 4, high: 6 },
  ILF: { low: 7, average: 10, high: 15 },
  EIF: { low: 5, average: 7, high: 10 },
} as const;

export interface IfpugElement {
  name: string;
  type: "ILF" | "EIF" | "EI" | "EO" | "EQ";
  det: number;
  /** データ機能は RET、トランザクション機能は FTR */
  ret?: number;
  ftr?: number;
  complexity: Complexity;
  points: number;
}

export interface IfpugFeatureCount {
  featureId: string;
  ei: number;
  eo: number;
  eq: number;
  ilf: number;
  eif: number;
  /** 調整前 FP */
  fp: number;
  elements: IfpugElement[];
  /** 画面の数と見た目の作り込みの度合い（ADR 0036 §3）。AI が出さなかった機能は null */
  screens: number | null;
  designLevel: "standard" | "high" | null;
}

/**
 * 機能ごとの要素の数と調整前 FP を計算する。一覧にない機能に割り当てられた要素は数えない（dropped に数だけ返す）。
 * データ機能は割り当てた1つの機能にだけ入るので、全機能の FP の合計はアプリケーションの調整前 FP になる
 */
export function countByFeature(featureIds: readonly string[], out: IfpugOutput): { features: IfpugFeatureCount[]; dropped: number } {
  const byId = new Map<string, IfpugFeatureCount>(featureIds.map((id) => [id, { featureId: id, ei: 0, eo: 0, eq: 0, ilf: 0, eif: 0, fp: 0, elements: [], screens: null, designLevel: null }]));
  let dropped = 0;
  const add = (featureId: string, e: IfpugElement) => {
    const f = byId.get(featureId);
    if (f === undefined) {
      dropped++;
      return;
    }
    f.elements.push(e);
    f.fp += e.points;
    if (e.type === "EI") f.ei++;
    else if (e.type === "EO") f.eo++;
    else if (e.type === "EQ") f.eq++;
    else if (e.type === "ILF") f.ilf++;
    else f.eif++;
  };
  for (const d of out.data_functions) {
    const complexity = dataComplexity(d.det, d.ret);
    add(d.feature_id, { name: d.name, type: d.type, det: d.det, ret: d.ret, complexity, points: IFPUG_WEIGHTS[d.type][complexity] });
  }
  for (const t of out.transactions) {
    const complexity = t.type === "EI" ? eiComplexity(t.det, t.ftr) : eoEqComplexity(t.det, t.ftr);
    add(t.feature_id, { name: t.name, type: t.type, det: t.det, ftr: t.ftr, complexity, points: IFPUG_WEIGHTS[t.type][complexity] });
  }
  for (const a of out.features) {
    const f = byId.get(a.feature_id);
    if (f === undefined) continue;
    f.screens = a.screens;
    f.designLevel = a.design_level;
  }
  return { features: [...byId.values()], dropped };
}
