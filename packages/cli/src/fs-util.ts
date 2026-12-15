import { appendFileSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

/** 書き込み途中のファイルを読まれないよう、一時ファイルに書いてから置き換える */
export function writeFileAtomic(path: string, data: string, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, data, { mode });
  renameSync(tmp, path);
}

/** 1行追記。小さな追記は OS がまとめて書くので、同時に呼ばれても行が混ざらない */
export function appendLine(path: string, line: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  appendFileSync(path, `${line}\n`, { mode: 0o600 });
}

export const LOCK_STALE_MS = 30_000;
const LOCK_WAIT_MS = 3_000;

/**
 * ディレクトリを作れたらロックを取れたとみなす簡易ロック。
 * hooks は並行して動くことがあるため、スナップショットの組み立てと送信をこれで直列にする。
 * 取れなければ fn を実行せずに null を返す（次の hook がやり直す）。
 */
export async function withLock<T>(lockPath: string, fn: () => Promise<T>, waitMs = LOCK_WAIT_MS): Promise<T | null> {
  const deadline = Date.now() + waitMs;
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  for (;;) {
    try {
      mkdirSync(lockPath);
      break;
    } catch {
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > LOCK_STALE_MS) {
          rmSync(lockPath, { recursive: true, force: true });
          continue;
        }
      } catch {
        continue;
      }
      if (Date.now() > deadline) return null;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  try {
    return await fn();
  } finally {
    rmSync(lockPath, { recursive: true, force: true });
  }
}
