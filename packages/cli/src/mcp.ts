/**
 * `deploycast mcp`：MCP サーバー（要件定義書 §4.5。フェーズ4）。stdio で JSON-RPC 2.0 を1行ずつやりとりする。
 * エージェントが呼べるツール：get_status / list_tasks / declare_task / complete_task。
 * - どのリポジトリかは、作業フォルダの GitHub のリモートから照合用の値を作って送る（リポジトリの名前は送らない）
 * - 呼ばれなくても hooks で記録は残る。ここは意味づけ（自己申告）だけ
 * - 送るのは数字と選択肢だけ。notes などの文章は受け取らない
 */
import { DOMAINS, isGitHubRepo, normalizeRemoteUrl, repoHmac, TASK_TYPES } from "@deploycast/shared";
import { createInterface } from "node:readline";
import { type Credentials, readCredentials } from "./credentials.ts";
import { gitState } from "./git.ts";
import type { Paths } from "./paths.ts";

export const MCP_PROTOCOL_VERSION = "2025-06-18";

interface RpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const featureArg = { type: "integer", minimum: 1, description: "タスク（機能）の番号。list_tasks で分かる" };

export const TOOLS = [
  {
    name: "get_status",
    description: "このリポジトリで、ここまでに使った AI の金額と、あといくら・あと何日かかりそうかを返す",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_tasks",
    description: "要件定義書から作ったタスク（機能）の一覧と状態（todo / doing / done）を返す",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "declare_task",
    description: "タスク（機能）に着手することを宣言する。着手前の自己見積もり（分・トークン）も残せる",
    inputSchema: {
      type: "object",
      properties: {
        feature: featureArg,
        self_estimate_minutes: { type: "integer", minimum: 0, description: "人とやりとりしながら完成させるまでの見込み（分）" },
        self_estimate_tokens: { type: "integer", minimum: 0, description: "完成までに使うトークンの見込み（入力＋出力）" },
      },
      required: ["feature"],
      additionalProperties: false,
    },
  },
  {
    name: "complete_task",
    description: "タスク（機能）が終わったことを申告する。種類と分野も申告できる",
    inputSchema: {
      type: "object",
      properties: {
        feature: featureArg,
        task_type: { type: "string", enum: [...TASK_TYPES] },
        domain: { type: "string", enum: [...DOMAINS] },
      },
      required: ["feature"],
      additionalProperties: false,
    },
  },
] as const;

export interface McpDeps {
  paths: Paths;
  cwd: string;
  fetch?: typeof fetch;
  /** 呼んだモデル（環境変数などから分かれば） */
  modelId?: string | undefined;
}

async function repoOf(creds: Credentials, cwd: string): Promise<string | null> {
  const remote = gitState(cwd).remoteUrl;
  const normalized = remote === null ? null : normalizeRemoteUrl(remote);
  if (normalized === null || !isGitHubRepo(normalized)) return null;
  return repoHmac(creds.repoKey, normalized);
}

const text = (t: string, isError = false) => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });

/** ツールを1回呼ぶ。失敗はエラーの結果として返す（MCP のエラーにしない） */
export async function callTool(name: string, args: Record<string, unknown>, deps: McpDeps): Promise<ReturnType<typeof text>> {
  const creds = readCredentials(deps.paths.credentials);
  if (creds === null) return text("DeployCast に接続されていません。ターミナルで npx deploycast init を実行してください。", true);
  if (creds.readKey === undefined) return text("読み取り用のキーがありません。npx deploycast init をもう一度実行してください。", true);
  const repo = await repoOf(creds, deps.cwd);
  if (repo === null) return text("この作業フォルダは GitHub のリポジトリではないため、使えません。", true);
  const int = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined);
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  const route: Record<string, [string, Record<string, unknown>]> = {
    get_status: ["/v1/mcp/status", {}],
    list_tasks: ["/v1/mcp/tasks", {}],
    declare_task: ["/v1/mcp/declare", { feature: int(args["feature"]), selfEstimateMinutes: int(args["self_estimate_minutes"]), selfEstimateTokens: int(args["self_estimate_tokens"]) }],
    complete_task: ["/v1/mcp/complete", { feature: int(args["feature"]), taskType: str(args["task_type"]), domain: str(args["domain"]) }],
  };
  const r = route[name];
  if (r === undefined) return text(`知らないツールです：${name}`, true);
  const body = JSON.stringify({ repoHmac: repo, ...r[1], ...(deps.modelId === undefined ? {} : { modelId: deps.modelId }) });
  try {
    const res = await (deps.fetch ?? fetch)(new URL(r[0], creds.apiUrl), {
      method: "POST",
      headers: { authorization: `Bearer ${creds.readKey}`, "content-type": "application/json" },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const reason: Record<string, string> = {
        unauthorized: "キーが無効です。npx deploycast init をもう一度実行してください。",
        unknown_repository: "このリポジトリは DeployCast に追加されていません。",
        unknown_task: "その番号のタスクはありません。list_tasks で確かめてください。",
      };
      return text(reason[String(json["error"])] ?? `DeployCast に接続できませんでした（HTTP ${res.status}）。`, true);
    }
    return text(JSON.stringify(json, null, 2));
  } catch {
    return text("DeployCast に接続できませんでした。", true);
  }
}

/** 1件の要求に答える。通知（id なし）には何も返さない */
export async function handleRpc(req: RpcRequest, deps: McpDeps): Promise<Record<string, unknown> | null> {
  const id = req.id ?? null;
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  switch (req.method) {
    case "initialize": {
      const asked = typeof req.params?.["protocolVersion"] === "string" ? (req.params["protocolVersion"] as string) : MCP_PROTOCOL_VERSION;
      return ok({ protocolVersion: asked, capabilities: { tools: {} }, serverInfo: { name: "deploycast", version: "0.0.0" } });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS });
    case "tools/call": {
      const name = String(req.params?.["name"] ?? "");
      const args = (req.params?.["arguments"] ?? {}) as Record<string, unknown>;
      return ok(await callTool(name, args, deps));
    }
    default:
      if (req.id === undefined) return null; // 通知（notifications/initialized など）
      return { jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } };
  }
}

/** stdin から1行ずつ読んで、stdout に答える */
export async function runMcp(deps: McpDeps): Promise<void> {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.trim() === "") continue;
    let req: RpcRequest;
    try {
      req = JSON.parse(line) as RpcRequest;
    } catch {
      process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`);
      continue;
    }
    const res = await handleRpc(req, deps);
    if (res !== null) process.stdout.write(`${JSON.stringify(res)}\n`);
  }
}
