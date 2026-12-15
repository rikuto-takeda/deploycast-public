import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { maybeAutoUpdate, readTar, readUpdateState, verifyRelease } from "../src/update.ts";
import { compareVersions } from "../src/version.ts";
import { tempPaths } from "./helpers.ts";

const keys = generateKeyPairSync("ed25519");
const PUBLIC = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
const other = generateKeyPairSync("ed25519");

/** npm の tarball と同じ形（ustar を gzip したもの）を作る */
function tarball(files: Record<string, Buffer | string>): Buffer {
  const parts: Buffer[] = [];
  for (const [name, content] of Object.entries(files)) {
    const body = Buffer.from(content);
    const h = Buffer.alloc(512);
    h.write(name, 0, 100, "utf8");
    h.write("0000644\0", 100);
    h.write("0000000\0", 108);
    h.write("0000000\0", 116);
    h.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
    h.write("00000000000\0", 136);
    h.write("0", 156);
    h.write("ustar\0", 257);
    h.write("00", 263);
    h.write("        ", 148);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
    parts.push(h, body, Buffer.alloc((512 - (body.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(parts));
}

function signed(version: string, bin: string, key = keys.privateKey): string {
  const sha256 = createHash("sha256").update(bin).digest("hex");
  return JSON.stringify({ version, sha256, signature: sign(null, Buffer.from(`deploycast-cli\n${version}\n${sha256}`), key).toString("base64") });
}

function registry(version: string, tgz: Buffer, opts: { integrity?: string; tarball?: string } = {}) {
  const calls: string[] = [];
  const url = opts.tarball ?? `https://registry.npmjs.org/deploycast/-/deploycast-${version}.tgz`;
  const fetch = (async (input: unknown) => {
    const u = String(input);
    calls.push(u);
    if (u === "https://registry.npmjs.org/deploycast/latest")
      return Response.json({ version, dist: { tarball: url, integrity: opts.integrity ?? `sha512-${createHash("sha512").update(tgz).digest("base64")}` } });
    if (u === url) return new Response(new Uint8Array(tgz));
    return new Response(null, { status: 404 });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

function installed() {
  const paths = tempPaths();
  mkdirSync(dirname(paths.binFile), { recursive: true });
  writeFileSync(paths.binFile, "old binary");
  return paths;
}

const NOW = new Date("2026-11-05T00:00:00Z");

describe("auto update (ADR 0033)", () => {
  it("replaces the binary when both the npm integrity and the DeployCast signature are valid, and keeps the old one", async () => {
    const paths = installed();
    // 試しに動かすと版を答える本体
    const bin = "#!/usr/bin/env node\nif (process.argv[2] === \"version\") console.log(\"0.2.0\");\n";
    const { fetch } = registry("0.2.0", tarball({ "package/dist/deploycast.mjs": bin, "package/dist/deploycast.mjs.sig": signed("0.2.0", bin) }));
    const r = await maybeAutoUpdate({ paths, selfPath: paths.binFile, fetch, now: NOW, currentVersion: "0.1.7", publicKey: PUBLIC }, true);
    expect(r).toEqual({ kind: "updated", from: "0.1.7", to: "0.2.0" });
    expect(readFileSync(paths.binFile, "utf8")).toBe(bin);
    expect(readFileSync(`${paths.binFile}.bak`, "utf8")).toBe("old binary");
    expect(readUpdateState(paths).lastUpdate).toEqual({ from: "0.1.7", to: "0.2.0", at: NOW.toISOString() });
  });

  it("does not replace the binary when the new version does not start or answers another version", async () => {
    for (const bin of ["#!/usr/bin/env node\nthis is not javascript(", "#!/usr/bin/env node\nconsole.log(\"0.1.0\");\n"]) {
      const paths = installed();
      const { fetch } = registry("0.2.0", tarball({ "package/dist/deploycast.mjs": bin, "package/dist/deploycast.mjs.sig": signed("0.2.0", bin) }));
      const r = await maybeAutoUpdate({ paths, selfPath: paths.binFile, fetch, now: NOW, currentVersion: "0.1.7", publicKey: PUBLIC }, true);
      expect(r).toEqual({ kind: "rejected", reason: "new version did not start" });
      expect(readFileSync(paths.binFile, "utf8")).toBe("old binary");
      expect(readdirSync(dirname(paths.binFile))).toEqual(["deploycast.mjs"]);
    }
  });

  it("refuses a package signed with another key, a signature for another version, or a tampered tarball", async () => {
    const bin = "evil";
    const cases = [
      registry("0.2.0", tarball({ "package/dist/deploycast.mjs": bin, "package/dist/deploycast.mjs.sig": signed("0.2.0", bin, other.privateKey) })),
      registry("0.2.0", tarball({ "package/dist/deploycast.mjs": bin, "package/dist/deploycast.mjs.sig": signed("0.1.9", bin) })),
      registry("0.2.0", tarball({ "package/dist/deploycast.mjs": bin })),
      registry("0.2.0", tarball({ "package/dist/deploycast.mjs": bin, "package/dist/deploycast.mjs.sig": signed("0.2.0", bin) }), { integrity: "sha512-AAAA" }),
      registry("0.2.0", tarball({ "package/dist/deploycast.mjs": bin, "package/dist/deploycast.mjs.sig": signed("0.2.0", bin) }), { tarball: "https://evil.example/deploycast-0.2.0.tgz" }),
    ];
    for (const { fetch } of cases) {
      const paths = installed();
      const r = await maybeAutoUpdate({ paths, selfPath: paths.binFile, fetch, now: NOW, currentVersion: "0.1.7", publicKey: PUBLIC }, true);
      expect(r.kind).toBe("rejected");
      expect(readFileSync(paths.binFile, "utf8")).toBe("old binary");
    }
  });

  it("never goes back to an older or the same version, checks at most once a day, and does nothing when turned off or run through npx", async () => {
    const bin = "x";
    const tgz = tarball({ "package/dist/deploycast.mjs": bin, "package/dist/deploycast.mjs.sig": signed("0.1.5", bin) });
    const paths = installed();
    const reg = registry("0.1.5", tgz);
    const deps = { paths, selfPath: paths.binFile, fetch: reg.fetch, now: NOW, currentVersion: "0.1.7", publicKey: PUBLIC };
    expect(await maybeAutoUpdate(deps, true)).toEqual({ kind: "up_to_date", version: "0.1.7" });
    expect(await maybeAutoUpdate({ ...deps, now: new Date(NOW.getTime() + 3600_000) }, true)).toEqual({ kind: "skipped", reason: "checked_recently" });
    expect(reg.calls).toHaveLength(1);
    const fresh = () => {
      const p = installed();
      return { ...deps, paths: p, selfPath: p.binFile };
    };
    expect(await maybeAutoUpdate(fresh(), false)).toEqual({ kind: "skipped", reason: "disabled" });
    expect(await maybeAutoUpdate({ ...fresh(), selfPath: "/tmp/_npx/deploycast.mjs" }, true)).toEqual({ kind: "skipped", reason: "not_installed" });
    expect(await maybeAutoUpdate({ ...fresh(), publicKey: null }, true)).toEqual({ kind: "skipped", reason: "no_key" });
  });

  it("reads files out of an npm tarball and verifies a release signature", async () => {
    const { gunzipSync } = await import("node:zlib");
    const files = readTar(gunzipSync(tarball({ "package/a.txt": "hello", "package/dist/b": "x".repeat(700) })));
    expect(files.get("package/a.txt")?.toString()).toBe("hello");
    expect(files.get("package/dist/b")?.length).toBe(700);
    expect(verifyRelease(Buffer.from("abc"), signed("1.0.0", "abc"), "1.0.0", PUBLIC)).toBe(true);
    expect(verifyRelease(Buffer.from("abd"), signed("1.0.0", "abc"), "1.0.0", PUBLIC)).toBe(false);
  });

  it("compares versions numerically", () => {
    expect(compareVersions("0.1.10", "0.1.9")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
    expect(compareVersions("1.0.0-dev", "1.0.0")).toBeLessThan(0);
    expect(compareVersions("0.2.0", "0.10.0")).toBeLessThan(0);
  });
});

describe("after an update (ADR 0033)", () => {
  it("re-applies this version's hooks once, without touching Codex when it has no hooks, and without new backups when nothing changed", async () => {
    const { reapplySetup } = await import("../src/init.ts");
    const { readdirSync } = await import("node:fs");
    const { CLI_VERSION } = await import("../src/version.ts");
    const paths = tempPaths();
    const ran: string[] = [];
    reapplySetup(paths, NOW, (cmd) => {
      ran.push(cmd);
      return true;
    });
    const settings = JSON.parse(readFileSync(paths.claudeSettings, "utf8")) as { hooks: Record<string, unknown> };
    expect(Object.keys(settings.hooks)).toContain("SessionStart");
    expect(readUpdateState(paths).appliedVersion).toBe(CLI_VERSION);
    expect(ran).toEqual([]); // 読み取り用キーがなければ MCP は登録しない
    reapplySetup(paths, new Date(NOW.getTime() + 1000), () => true);
    expect(readdirSync(dirname(paths.claudeSettings)).filter((f) => f.includes("deploycast-backup"))).toEqual([]);
    expect(() => readFileSync(paths.codexHooks)).toThrow();
  });

  it("adds Codex hooks on a PC where Codex was installed after init", async () => {
    const { reapplySetup } = await import("../src/init.ts");
    const paths = tempPaths();
    mkdirSync(paths.codexHome, { recursive: true });
    reapplySetup(paths, NOW, () => true);
    const hooks = JSON.parse(readFileSync(paths.codexHooks, "utf8")) as { hooks: Record<string, unknown> };
    expect(JSON.stringify(hooks.hooks)).toContain("--tool codex");
  });
});
