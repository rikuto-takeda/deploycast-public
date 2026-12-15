import { first } from "../db.ts";
import { sha256Hex } from "./crypto.ts";

/** キーの接頭辞。dc_（DeployCast）と、前の名前のときに発行した atk_ */
const isKey = (key: string) => key.startsWith("dc_") || key.startsWith("atk_");

/** 送信専用キーで認証する。送信専用キー以外（将来の読み取り用キー）では送れない */
/** 読み取り用のキー（MCP。§4.5）。送信用キーでは読めない */
export async function readKey(db: D1Database, authorization: string | undefined): Promise<{ id: string; user_id: string; device_name: string } | null> {
  const header = authorization ?? "";
  const key = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (!isKey(key)) return null;
  const row = await first<{ id: string; user_id: string; scope: string; device_name: string }>(
    db,
    "SELECT id, user_id, scope, device_name FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL",
    await sha256Hex(key),
  );
  return row === null || row.scope !== "read" ? null : row;
}

export async function ingestKey(
  db: D1Database,
  authorization: string | undefined,
): Promise<{ id: string; user_id: string; last_used_at: string | null } | null> {
  const header = authorization ?? "";
  const key = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (!isKey(key)) return null;
  const apiKey = await first<{ id: string; user_id: string; scope: string; last_used_at: string | null }>(
    db,
    "SELECT id, user_id, scope, last_used_at FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL",
    await sha256Hex(key),
  );
  return apiKey === null || apiKey.scope !== "ingest" ? null : apiKey;
}
