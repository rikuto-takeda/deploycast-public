// 公開の前に、CLI の本体に署名する（ADR 0033）。秘密鍵は運営者の PC にだけ置く。
// 鍵の場所：DEPLOYCAST_SIGNING_KEY（既定 ~/.config/deploycast-release/signing-key.pem）
import { createHash, createPrivateKey, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const keyPath = process.env.DEPLOYCAST_SIGNING_KEY ?? join(homedir(), ".config", "deploycast-release", "signing-key.pem");
let key;
try {
  key = createPrivateKey(readFileSync(keyPath, "utf8"));
} catch {
  console.error(`署名の鍵が読めません：${keyPath}\n（鍵を作るのは最初の1回だけ：node scripts/keygen.mjs）`);
  process.exit(1);
}
const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const bin = readFileSync(new URL("../dist/deploycast.mjs", import.meta.url));
// 本体に埋め込んだ版と package.json の版が違えば、署名しない（ビルドし忘れ）
if (!bin.includes(JSON.stringify(version))) {
  console.error(`dist/deploycast.mjs に版 ${version} が入っていません。先に pnpm build を実行してください。`);
  process.exit(1);
}
const sha256 = createHash("sha256").update(bin).digest("hex");
const signature = sign(null, Buffer.from(`deploycast-cli\n${version}\n${sha256}`), key).toString("base64");
writeFileSync(new URL("../dist/deploycast.mjs.sig", import.meta.url), `${JSON.stringify({ version, sha256, signature })}\n`);
console.log(`signed deploycast ${version}`);
