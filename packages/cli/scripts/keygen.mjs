// 署名の鍵を作る（最初の1回だけ。ADR 0033）。秘密鍵は運営者の PC にだけ置き、バックアップを取っておく。
// 表示される公開鍵を src/update.ts の RELEASE_PUBLIC_KEY に埋め込む
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const keyPath = process.env.DEPLOYCAST_SIGNING_KEY ?? join(homedir(), ".config", "deploycast-release", "signing-key.pem");
if (existsSync(keyPath)) {
  console.error(`鍵はもうあります：${keyPath}（作り直すと、今の利用者の自動更新が止まります）`);
  process.exit(1);
}
const { privateKey, publicKey } = generateKeyPairSync("ed25519");
mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
writeFileSync(keyPath, privateKey.export({ type: "pkcs8", format: "pem" }), { mode: 0o600 });
console.log(`秘密鍵を保存しました：${keyPath}（バックアップを取ってください。リポジトリには入れないでください）`);
console.log("公開鍵（src/update.ts の RELEASE_PUBLIC_KEY に入れる）：");
console.log(publicKey.export({ type: "spki", format: "pem" }));
