import { describe, expect, it } from "vitest";
import { maskPrompt, matchesReworkKeyword, PROMPT_TEXT_MAX } from "../src/prompt-intent.ts";

describe("matchesReworkKeyword", () => {
  it.each(["違う、そうじゃない", "ボタンが動かない", "エラーが出る", "ここ直して", "修正してください", "This is broken", "doesn't work", "Fix the login"])(
    "matches %s",
    (text) => expect(matchesReworkKeyword(text)).toBe(true),
  );

  it.each(["ログイン画面を作って", "add a prefix to the ids", "設定画面を追加して", "refactor the parser"])("does not match %s", (text) =>
    expect(matchesReworkKeyword(text)).toBe(false),
  );
});

describe("maskPrompt", () => {
  it("hides keys, tokens, passwords and emails", () => {
    const masked = maskPrompt(
      [
        "key sk-proj-abcdefghijklmnopqrstuvwxyz0123",
        "gh ghp_abcdefghijklmnopqrstuvwxyz012345",
        "aws AKIAABCDEFGHIJKLMNOP",
        "password: hunter2!",
        "API_KEY=abc123",
        "mail taro@example.co.jp",
        "jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop",
        "hash 0123456789abcdef0123456789abcdef",
      ].join("\n"),
    );
    for (const secret of ["sk-proj", "ghp_", "AKIA", "hunter2", "abc123", "taro@", "eyJhbGci", "0123456789abcdef0123"]) {
      expect(masked).not.toContain(secret);
    }
    expect(masked).toContain("password: [伏せ字]");
  });

  it("cuts to the first PROMPT_TEXT_MAX characters, counting Japanese as one each", () => {
    expect(Array.from(maskPrompt("あ".repeat(5000)))).toHaveLength(PROMPT_TEXT_MAX);
    expect(maskPrompt("短い")).toBe("短い");
  });
});
