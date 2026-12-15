/**
 * 見せない見積もり（ADR 0011）で、OpenAI の Responses API を呼ぶ。
 *
 * 要件定義書は1回だけ読ませる。WBS・FP・SP・ボトムアップを1回の呼び出しでまとめて出させ、
 * γ を使った見積もりなどの計算はコードで行う（AI に何度も読ませない）。
 * 読ませる文書は AI を使わずにコードで選ぶ（estimate/discover.ts）。
 *
 * それでも同じ文書をもう一度送ることがある（応答が壊れていたときのやり直しなど）。そのときは30分以内なら
 * プロンプトキャッシュで入力単価が 1/20 になるように、入力を次の順に並べる（ADR 0011 §4.1）。
 *   1. 変わらない指示文
 *   2. 文書（パスの順。毎回まったく同じ文字列）＋ キャッシュの区切り
 *   3. 今回の指示
 *
 * DeployCast の鍵で呼ぶのは、この見積もりと Jev の対応づけだけ。ユーザーの入力をそのまま渡す入口は作らない（ADR 0011 §5）。
 */

export const ESTIMATE_MODEL = "gpt-6.1-sol";
const RESPONSES_URL = "https://api.openai.com/v1/responses";
/** prompt_cache_key の長さの上限（超えると 400 になる） */
const MAX_CACHE_KEY = 64;

/** 1回に読む文書 */
export interface SourceDoc {
  path: string;
  text: string;
}

export interface CachedRequestInput {
  /** 変わらない指示文（コードの中に固定したもの） */
  instructions: string;
  docs: SourceDoc[];
  /** 今回の指示 */
  prompt: string;
  /** プロジェクトごとのキー。キャッシュの振り分けに使う（OpenAI の上限は64文字） */
  cacheKey: string;
  /** 構造化出力の JSON Schema */
  schema: { name: string; schema: Record<string, unknown> };
}

/** 文書を1つの文字列にする。順番と区切りを固定し、同じ文書なら毎回同じ文字列になるようにする */
export function renderDocs(docs: SourceDoc[]): string {
  return [...docs]
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((d) => `=== ${d.path} ===\n${d.text.replace(/\r\n/g, "\n")}`)
    .join("\n\n");
}

export function buildCachedRequest(input: CachedRequestInput): Record<string, unknown> {
  return {
    model: ESTIMATE_MODEL,
    store: false,
    prompt_cache_key: input.cacheKey.slice(0, MAX_CACHE_KEY),
    // 区切り（文書の終わり）までをキャッシュする。gpt-5.6 以降は ttl に 30m だけを指定できる
    prompt_cache_options: { mode: "explicit", ttl: "30m" },
    input: [
      {
        role: "developer",
        content: [
          { type: "input_text", text: input.instructions },
          // 差分だけを読ませるとき（文書なし）は、指示文の終わりを区切りにする
          ...(input.docs.length === 0
            ? []
            : [{ type: "input_text", text: renderDocs(input.docs), prompt_cache_breakpoint: { mode: "explicit" } }]),
        ],
      },
      { role: "user", content: [{ type: "input_text", text: input.prompt }] },
    ],
    text: { format: { type: "json_schema", name: input.schema.name, schema: input.schema.schema, strict: true } },
  };
}

export interface LlmUsage {
  /** 入力の合計（キャッシュ読み込み・書き込みを含む） */
  inputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
}

/** gpt-6.1-sol の単価（100万トークンあたりのドル ＝ 1トークンあたりのマイクロドル）。2026-10-08 確認 */
const PRICE = { input: 2, cached: 0.1, cacheWrite: 2.5, output: 10 } as const;
/** これを超える入力は、入力とキャッシュが2倍、出力が1.5倍 */
const LONG_CONTEXT_TOKENS = 272_000;

export function costMicro(u: LlmUsage): number {
  const long = u.inputTokens > LONG_CONTEXT_TOKENS;
  const inMul = long ? 2 : 1;
  const outMul = long ? 1.5 : 1;
  const uncached = Math.max(0, u.inputTokens - u.cachedTokens - u.cacheWriteTokens);
  return Math.round(
    (uncached * PRICE.input + u.cachedTokens * PRICE.cached + u.cacheWriteTokens * PRICE.cacheWrite) * inMul +
      u.outputTokens * PRICE.output * outMul,
  );
}

interface ResponsesBody {
  model?: string;
  output_text?: string;
  output?: { type: string; content?: { type: string; text?: string }[] }[];
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
  };
}

export function parseUsage(body: ResponsesBody): LlmUsage {
  const u = body.usage ?? {};
  return {
    inputTokens: u.input_tokens ?? 0,
    cachedTokens: u.input_tokens_details?.cached_tokens ?? 0,
    cacheWriteTokens: u.input_tokens_details?.cache_write_tokens ?? 0,
    outputTokens: u.output_tokens ?? 0,
  };
}

function outputText(body: ResponsesBody): string {
  if (typeof body.output_text === "string") return body.output_text;
  return (body.output ?? [])
    .filter((o) => o.type === "message")
    .flatMap((o) => o.content ?? [])
    .filter((c) => c.type === "output_text")
    .map((c) => c.text ?? "")
    .join("");
}

export class LlmError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface StepResult {
  modelId: string;
  text: string;
  usage: LlmUsage;
  costMicro: number;
}

/** 1回呼ぶ。応答の本文はログに出さない */
export async function runStep(apiKey: string, input: CachedRequestInput): Promise<StepResult> {
  if ((apiKey ?? "") === "") throw new LlmError(0, "OPENAI_API_KEY is not set");
  const res = await fetch(RESPONSES_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify(buildCachedRequest(input)),
  });
  if (!res.ok) {
    // 原因を追えるよう、エラーの種類と項目名だけをログに出す（本文・文書は出さない）
    const err = ((await res.json().catch(() => null)) as { error?: { code?: string; param?: string } } | null)?.error;
    console.error("openai responses failed", res.status, err?.code ?? "", err?.param ?? "");
    throw new LlmError(res.status, `OpenAI responses failed: ${res.status}`);
  }
  const body = (await res.json()) as ResponsesBody;
  const usage = parseUsage(body);
  return { modelId: body.model ?? ESTIMATE_MODEL, text: outputText(body), usage, costMicro: costMicro(usage) };
}
