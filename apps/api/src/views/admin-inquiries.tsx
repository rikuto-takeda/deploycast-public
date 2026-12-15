/**
 * 運営者の画面：問い合わせ（要件定義書 §4.6）。対応していないものを上に、新しい順に並べる。
 * 1件ずつ、種類・送った人・どの画面から・日時を見出しの下に小さく出し、本文をそのまま（改行を残して）出す
 */
import { categoryLabel, type InquiryRow } from "../domain/inquiries.ts";
import { AdminNav } from "./admin-pages.tsx";

export const inquiriesCss = `
.inq{list-style:none;margin:0;padding:0;border-top:1px solid var(--line)}
.inq li{padding:24px 0;border-bottom:1px solid var(--line)}
.inq .head{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 16px;margin:0 0 10px}
.inq .cat{font-weight:700}
.inq .cat.bug{color:var(--danger)}
.inq .meta{color:var(--muted);font-size:13px}
.inq .body{white-space:pre-wrap;overflow-wrap:anywhere;margin:0 0 12px;max-width:44em;line-height:1.8}
.inq form{margin:0}
.inq button{background:none;color:var(--text);border:1px solid var(--line);padding:6px 14px;min-height:40px;width:auto;font-size:14px;font-weight:600}
.inq button:hover{background:var(--hover)}
.inq li.handled .body,.inq li.handled .cat{color:var(--muted)}
.inq-count{color:var(--muted);margin:0 0 24px}
`;

function jstDateTime(iso: string): string {
  const d = new Date(Date.parse(iso) + 9 * 3600 * 1000);
  return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

export function InquiriesPage({ rows, csrf, action }: { rows: InquiryRow[]; csrf: string; action: string }) {
  const open = rows.filter((r) => r.handledAt === null).length;
  return (
    <div class="page admin">
      <style dangerouslySetInnerHTML={{ __html: inquiriesCss }} />
      <AdminNav current="inquiries" />
      <h1 class="title">問い合わせ</h1>
      <p class="inq-count">
        未対応 {open}件 ／ 全部で {rows.length}件
      </p>
      {rows.length === 0 ? (
        <p class="empty">まだ問い合わせはありません。</p>
      ) : (
        <ul class="inq">
          {rows.map((r) => (
            <li class={r.handledAt === null ? "" : "handled"}>
              <p class="head">
                <span class={`cat ${r.category}`}>{categoryLabel(r.category)}</span>
                <span class="meta">
                  {r.githubLogin === null || r.githubLogin === "" ? "（退会した人）" : `@${r.githubLogin}`}
                  {r.pagePath !== null && `・${r.pagePath} から`}・{jstDateTime(r.createdAt)}
                  {r.handledAt !== null && `・${jstDateTime(r.handledAt)} に対応済み`}
                </span>
              </p>
              <p class="body">{r.body}</p>
              <form method="post" action={action}>
                <input type="hidden" name="csrf" value={csrf} />
                <input type="hidden" name="id" value={r.id} />
                <input type="hidden" name="handled" value={r.handledAt === null ? "1" : "0"} />
                <button type="submit">{r.handledAt === null ? "対応済みにする" : "未対応に戻す"}</button>
              </form>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
