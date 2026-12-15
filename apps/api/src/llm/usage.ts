/** 見積もりと対応づけに使った AI の利用料を記録する（DeployCast の負担。ユーザーの「ここまでいくら」には入れない） */
import { run } from "../db.ts";

export interface LlmUsageRow {
  projectId: string | null;
  /** wbs：要件定義書の最初の読み込み ／ wbs_update：差分の読み込み ／ link：対応づけ ／ link_classify：対応づけと種類・分野の分類 ／ intent：プロンプトの分類 ／ fp_measure：FP の IFPUG の手順での数え直し（ADR 0035） */
  purpose: "wbs" | "wbs_update" | "link" | "link_classify" | "intent" | "fp_measure";
  /** 要件定義書の読み込みのとき、どの版か */
  wbsVersionId?: string;
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costMicro: number;
  createdAt: string;
}

export async function recordLlmUsage(db: D1Database, u: LlmUsageRow): Promise<void> {
  await run(
    db,
    `INSERT INTO llm_usage (project_id, purpose, model_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_micro, batch, created_at, wbs_version_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    u.projectId,
    u.purpose,
    u.modelId,
    u.inputTokens,
    u.outputTokens,
    u.cacheReadTokens,
    u.cacheWriteTokens,
    u.costMicro,
    u.createdAt,
    u.wbsVersionId ?? null,
  );
}
