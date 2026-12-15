import { describe, expect, it } from "vitest";
import { activeSeconds } from "../src/active-time.ts";

const at = (min: number, sec = 0) => new Date(Date.UTC(2026, 9, 6, 10, min, sec)).toISOString();

describe("activeSeconds", () => {
  it("counts AI time and short gaps", () => {
    const turns = [
      { startedAt: at(0), endedAt: at(2) }, // 120s
      { startedAt: at(4), endedAt: at(5) }, // 120s gap (<=5min) + 60s
    ];
    expect(activeSeconds(turns)).toBe(300);
  });

  it("drops gaps longer than the threshold", () => {
    const turns = [
      { startedAt: at(0), endedAt: at(1) },
      { startedAt: at(30), endedAt: at(31) },
    ];
    expect(activeSeconds(turns)).toBe(120);
  });

  it("recomputes with a different threshold", () => {
    const turns = [
      { startedAt: at(0), endedAt: at(1) },
      { startedAt: at(9), endedAt: at(10) },
    ];
    expect(activeSeconds(turns, 300)).toBe(120);
    expect(activeSeconds(turns, 600)).toBe(600);
  });

  it("ignores unfinished turns and does not double count overlaps", () => {
    const turns = [
      { startedAt: at(0), endedAt: at(2) },
      { startedAt: at(1), endedAt: at(3) },
      { startedAt: at(4), endedAt: null },
    ];
    // 0〜3分（重なりを1回だけ）＋ 3〜4分の確認時間。実行中のターン自体は数えない
    expect(activeSeconds(turns)).toBe(240);
  });

  it("returns 0 for no turns", () => {
    expect(activeSeconds([])).toBe(0);
  });
});
