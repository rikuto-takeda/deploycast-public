/**
 * 改名前（アトイクラ）の置き場所から、記録を引き継ぐ（ADR 0028）。
 *
 * 置き場所が ~/.config/atoikura から ~/.config/deploycast に変わったとき、セッションのイベントログを引き継がないと、
 * 続いているセッションの開始時刻とプロンプトの記録が、新しい置き場所で記録を始めた時刻からになってしまう
 * （サーバーは送られたスナップショットで上書きするため、それまでの記録も消える）。
 *
 * - 鍵・設定は、新しい置き場所になければ写す
 * - セッションの記録（イベントログ・読み取り位置など）は、新しい置き場所になければ写す
 * - 両方にイベントログがあるセッションは、前の置き場所のログを `<id>.legacy.events.jsonl` に写し、今のログより前に読む。
 *   今のログは書き換えない（hooks が同時に追記しても行を失わないため）
 * - 送信待ちは、新しい置き場所でまだ記録していないセッションの分だけ写す（新しい記録があれば、そちらの方が新しい）
 * - 前の置き場所は消さない。1度だけ行う（印のディレクトリを作れた1つのプロセスだけが行う）
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Paths } from "./paths.ts";

const EVENTS = ".events.jsonl";

/** 引き継いだら、写したファイルの数を返す。引き継ぐものがない、またはもう引き継いでいれば null */
export function importLegacyHome(paths: Paths): number | null {
  const legacy = paths.legacyRoot;
  if (legacy === null || legacy === paths.root || !existsSync(legacy)) return null;
  mkdirSync(paths.root, { recursive: true, mode: 0o700 });
  try {
    mkdirSync(join(paths.root, ".legacy-imported"));
  } catch {
    return null; // もう引き継いだ（か、ほかのプロセスが引き継いでいる）
  }
  let copied = 0;
  const copy = (from: string, to: string) => {
    if (existsSync(to) || !existsSync(from)) return;
    copyFileSync(from, to);
    copied += 1;
  };
  copy(join(legacy, "credentials.json"), paths.credentials);
  copy(join(legacy, "config.json"), paths.config);

  const oldState = join(legacy, "state");
  mkdirSync(paths.stateDir, { recursive: true, mode: 0o700 });
  const recordedNow = new Set(list(paths.stateDir).filter((f) => f.endsWith(EVENTS)).map((f) => f.slice(0, -EVENTS.length)));
  for (const f of list(oldState)) {
    const from = join(oldState, f);
    const to = join(paths.stateDir, f);
    if (f.endsWith(EVENTS) && existsSync(to)) {
      const id = f.slice(0, -EVENTS.length);
      // 前のログが今のログより前に終わっているときだけ、前半として読む（同じ時刻の行が混ざって二重にならないように）
      const old = span(from);
      const now = span(to);
      if (old !== null && (now === null || old.last <= now.first)) copy(from, join(paths.stateDir, `${id}.legacy${EVENTS}`));
      continue;
    }
    copy(from, to);
  }

  const oldOutbox = join(legacy, "outbox");
  mkdirSync(paths.outboxDir, { recursive: true, mode: 0o700 });
  for (const f of list(oldOutbox)) {
    if (recordedNow.has(f.replace(/\.json$/, ""))) continue;
    copy(join(oldOutbox, f), join(paths.outboxDir, f));
  }
  return copied;
}

function list(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** イベントログの最初と最後の時刻 */
function span(path: string): { first: string; last: string } | null {
  let first: string | null = null;
  let last: string | null = null;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (line.length === 0) continue;
    try {
      const t = (JSON.parse(line) as { t?: unknown }).t;
      if (typeof t !== "string") continue;
      if (first === null || t < first) first = t;
      if (last === null || t > last) last = t;
    } catch {
      // 壊れた行は飛ばす
    }
  }
  return first === null || last === null ? null : { first, last };
}
