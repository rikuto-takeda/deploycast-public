import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectFrameworks } from "../src/repo-lines.ts";
import { buildTurns } from "../src/session.ts";
import { tempDir } from "./helpers.ts";

describe("context compaction per turn", () => {
  it("counts compactions and the automatic ones", () => {
    const turns = buildTurns([
      { e: "prompt", t: "2026-10-08T10:00:00.000Z" },
      { e: "compact", t: "2026-10-08T10:01:00.000Z", auto: true },
      { e: "compact", t: "2026-10-08T10:02:00.000Z", auto: false },
      { e: "stop", t: "2026-10-08T10:03:00.000Z" },
    ]);
    expect(turns[0]).toMatchObject({ compactions: 2, autoCompactions: 1 });
  });
});

describe("framework detection in the working tree", () => {
  it("reads only manifest files and returns framework names", () => {
    const dir = tempDir("deploycast-fw-");
    mkdirSync(join(dir, "web"));
    writeFileSync(join(dir, "web", "package.json"), JSON.stringify({ dependencies: { hono: "^4" } }));
    writeFileSync(join(dir, "requirements.txt"), "fastapi\n");
    writeFileSync(join(dir, "notes.md"), "we might use django");
    expect(detectFrameworks(dir, ["web/package.json", "requirements.txt", "notes.md"])).toEqual(["FastAPI", "Hono"]);
  });
});
