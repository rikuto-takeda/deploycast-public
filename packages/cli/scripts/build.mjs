// CLI を1つのファイルにまとめ、package.json の版を埋め込む（ADR 0033）
import { readFileSync } from "node:fs";
import { build } from "esbuild";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
await build({
  entryPoints: [new URL("../src/main.ts", import.meta.url).pathname],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node20",
  minify: true,
  outfile: new URL("../dist/deploycast.mjs", import.meta.url).pathname,
  banner: { js: "#!/usr/bin/env node" },
  define: { __DEPLOYCAST_CLI_VERSION__: JSON.stringify(version) },
});
console.log(`built deploycast ${version}`);
