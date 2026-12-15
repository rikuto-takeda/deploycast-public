/**
 * CLI の接続（ブラウザ承認）。要件定義書 §4.6、ADR 0006。
 * 1. CLI が POST /v1/cli/authorize で確認コードを受け取り、ブラウザで承認ページを開く
 * 2. ユーザーがログインした状態で「このPCを接続」を押す
 * 3. CLI が POST /v1/cli/token で待ち、承認されたら送信専用キーとリポジトリ照合用の鍵を1度だけ受け取る
 */
import { ingestKey } from "../lib/ingest-key.ts";
import { Hono } from "hono";
import { z } from "zod";
import { first, run } from "../db.ts";
import { userRepoKey } from "../domain/access.ts";
import { newId, randomToken, sha256Hex, timingSafeEqual } from "../lib/crypto.ts";
import { addSeconds, nowIso } from "../lib/time.ts";
import { currentUser } from "../lib/web-session.ts";
import { Layout } from "../views/layout.tsx";
import { DASHBOARD } from "../lib/paths.ts";

const CODE_TTL_SECONDS = 600;
const POLL_INTERVAL_SECONDS = 2;
// 読み間違えやすい文字（0/O、1/I/L など）を除いた英字
const USER_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ";

function userCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const chars = Array.from(bytes, (b) => USER_CODE_ALPHABET[b % USER_CODE_ALPHABET.length]);
  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

export const cli = new Hono<{ Bindings: Env }>();

cli.post("/v1/cli/authorize", async (c) => {
  const ip = c.req.header("cf-connecting-ip") ?? "local";
  if (!(await c.env.DEVICE_LIMITER.limit({ key: ip })).success) return c.json({ error: "rate_limited" }, 429);
  const body = z
    .object({ deviceName: z.string().min(1).max(100) })
    .safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid_request" }, 400);

  const deviceCode = randomToken();
  const code = userCode();
  const now = nowIso();
  await run(
    c.env.DB,
    `INSERT INTO device_codes (device_code_hash, user_code, device_name, status, created_at, expires_at)
     VALUES (?, ?, ?, 'pending', ?, ?)`,
    await sha256Hex(deviceCode),
    code,
    body.data.deviceName,
    now,
    addSeconds(now, CODE_TTL_SECONDS),
  );
  return c.json({
    deviceCode,
    userCode: code,
    verificationUri: `${c.env.PUBLIC_URL}/cli/approve?code=${code}`,
    interval: POLL_INTERVAL_SECONDS,
    expiresIn: CODE_TTL_SECONDS,
  });
});

/**
 * この PC の送信用キーがまだ使えるか（ADR 0033）。使えれば init は承認をとばし、本体と hooks の入れ替えだけを行う。
 * 送信用キーと読み取り用キーは組で作られ、組で無効になるので、送信用キーだけを確かめる
 */
cli.post("/v1/cli/check", async (c) => {
  const key = await ingestKey(c.env.DB, c.req.header("authorization"));
  if (key === null) return c.json({ error: "unauthorized" }, 401);
  if (!(await c.env.INGEST_LIMITER.limit({ key: key.id })).success) return c.json({ error: "rate_limited" }, 429);
  return c.json({ ok: true });
});

cli.post("/v1/cli/token", async (c) => {
  const body = z.object({ deviceCode: z.string().min(1).max(200) }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid_request" }, 400);
  const hash = await sha256Hex(body.data.deviceCode);
  const row = await first<{ status: string; user_id: string | null; device_name: string; expires_at: string }>(
    c.env.DB,
    "SELECT status, user_id, device_name, expires_at FROM device_codes WHERE device_code_hash = ?",
    hash,
  );
  if (row === null) return c.json({ error: "invalid_grant" }, 400);
  if (row.status === "denied") return c.json({ error: "access_denied" }, 403);
  if (row.status === "consumed" || row.expires_at <= nowIso()) return c.json({ error: "expired_token" }, 410);
  if (row.status === "pending" || row.user_id === null) return c.json({ error: "authorization_pending" }, 428);

  // 承認済み → 1度だけキーを発行する（同時に2回取りに来ても、片方しか通らない）
  const claimed = await run(
    c.env.DB,
    "UPDATE device_codes SET status = 'consumed' WHERE device_code_hash = ? AND status = 'approved'",
    hash,
  );
  if (claimed.meta.changes !== 1) return c.json({ error: "expired_token" }, 410);

  const apiKey = `dc_${randomToken()}`;
  // MCP サーバー（§4.5）用の読み取り用キー。送信用キーの権限は広げず、別に発行して組にする
  const readKey = `dc_${randomToken()}`;
  const ingestId = newId();
  const now = nowIso();
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO api_keys (id, user_id, device_name, key_hash, scope, created_at) VALUES (?, ?, ?, ?, 'ingest', ?)").bind(
      ingestId,
      row.user_id,
      row.device_name,
      await sha256Hex(apiKey),
      now,
    ),
    c.env.DB.prepare("INSERT INTO api_keys (id, user_id, device_name, key_hash, scope, created_at, paired_with) VALUES (?, ?, ?, ?, 'read', ?, ?)").bind(
      newId(),
      row.user_id,
      row.device_name,
      await sha256Hex(readKey),
      now,
      ingestId,
    ),
  ]);
  const repoKey = await userRepoKey(c.env, row.user_id);
  if (repoKey === null) return c.json({ error: "server_error" }, 500);
  return c.json({ apiKey, readKey, repoKey });
});

async function pendingCode(db: D1Database, code: string) {
  return first<{ device_name: string; expires_at: string; status: string }>(
    db,
    "SELECT device_name, expires_at, status FROM device_codes WHERE user_code = ?",
    code.toUpperCase(),
  );
}

function Expired() {
  return (
    <Layout title="確認コードが無効です">
      <h1>このコードは使えません</h1>
      <p>期限が切れたか、すでに使われています。ターミナルで、もう一度 npx deploycast init を実行してください。</p>
    </Layout>
  );
}

cli.get("/cli/approve", async (c) => {
  const code = c.req.query("code") ?? "";
  const user = await currentUser(c);
  if (user === null) return c.redirect(`/login?next=${encodeURIComponent(`/cli/approve?code=${code}`)}`);
  const row = await pendingCode(c.env.DB, code);
  if (row === null || row.status !== "pending" || row.expires_at <= nowIso()) return c.html(<Expired />, 410);

  return c.html(
    <Layout title="このPCを接続">
      <h1>このPCを接続しますか</h1>
      <p class="lead">ターミナルに表示されているコードと同じか確かめてください。</p>
      <p class="code">{code.toUpperCase()}</p>
      <dl>
        <dt>PC</dt>
        <dd>{row.device_name}</dd>
        <dt>アカウント</dt>
        <dd>{user.githubLogin}</dd>
      </dl>
      <p class="muted">
        接続すると、このPCの Claude Code の使用量（トークン数・時間・ブランチ名などの数値）が記録されます。コードや会話の内容は送られません。
      </p>
      <form method="post" action="/cli/approve" class="actions">
        <input type="hidden" name="code" value={code.toUpperCase()} />
        <input type="hidden" name="csrf" value={user.csrf} />
        <button type="submit" name="decision" value="approve">
          このPCを接続
        </button>
        <button type="submit" name="decision" value="deny" class="text">
          接続しない
        </button>
      </form>
    </Layout>,
  );
});

cli.post("/cli/approve", async (c) => {
  const user = await currentUser(c);
  if (user === null) return c.redirect("/login");
  const form = await c.req.parseBody();
  const code = String(form["code"] ?? "").toUpperCase();
  if (!timingSafeEqual(String(form["csrf"] ?? ""), user.csrf)) return c.text("forbidden", 403);
  const approve = form["decision"] === "approve";

  const result = await run(
    c.env.DB,
    `UPDATE device_codes SET status = ?, user_id = ?, approved_at = ?
      WHERE user_code = ? AND status = 'pending' AND expires_at > ?`,
    approve ? "approved" : "denied",
    user.id,
    nowIso(),
    code,
    nowIso(),
  );
  if (result.meta.changes !== 1) return c.html(<Expired />, 410);

  return c.html(<ApproveResult approve={approve} />);
});

/** 接続を決めたあとの画面（モックの /__mock/cli/approved からも使う） */
export function ApproveResult({ approve }: { approve: boolean }) {
  return (
    <Layout title={approve ? "接続しました" : "接続しませんでした"}>
      <h1>{approve ? "接続しました" : "接続しませんでした"}</h1>
      <p class="lead">
        {approve
          ? "設定はターミナルで自動で終わります。ターミナルに「接続しました」と出たら完了です。"
          : "このPCは接続されていません。ターミナルの操作は終了します。"}
      </p>
      {approve && <p class="muted">あとは Claude Code・Codex・Antigravity をいつもどおり使うだけで、AI のコストが記録されます。</p>}
      <div class="actions">
        <a class={approve ? "button" : undefined} href={DASHBOARD}>
          ダッシュボードへ進む
        </a>
      </div>
    </Layout>
  );
}
