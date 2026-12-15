import { readFileSync } from "node:fs";
import { writeFileAtomic } from "./fs-util.ts";

export interface Credentials {
  /** 送信専用の API キー（ADR 0006） */
  apiKey: string;
  /** リポジトリ識別子の HMAC に使う、ユーザーごとの鍵 */
  repoKey: string;
  apiUrl: string;
  /** MCP サーバー用の読み取り用キー（§4.5）。古い init では持っていない */
  readKey?: string | undefined;
}

export function readCredentials(path: string): Credentials | null {
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (
      typeof raw === "object" &&
      raw !== null &&
      "apiKey" in raw &&
      "repoKey" in raw &&
      "apiUrl" in raw &&
      typeof raw.apiKey === "string" &&
      typeof raw.repoKey === "string" &&
      typeof raw.apiUrl === "string"
    ) {
      const readKey = "readKey" in raw && typeof raw.readKey === "string" ? raw.readKey : undefined;
      return { apiKey: raw.apiKey, repoKey: raw.repoKey, apiUrl: raw.apiUrl, ...(readKey === undefined ? {} : { readKey }) };
    }
    return null;
  } catch {
    return null;
  }
}

/** 本人だけが読み書きできる権限（0600）で保存する */
export function writeCredentials(path: string, creds: Credentials): void {
  writeFileAtomic(path, `${JSON.stringify(creds, null, 2)}\n`, 0o600);
}
