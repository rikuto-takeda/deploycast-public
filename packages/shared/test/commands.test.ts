import { describe, expect, it } from "vitest";
import { parseCommand } from "../src/commands.ts";

describe("parseCommand", () => {
  it("keeps built-in command names and known keywords only", () => {
    expect(parseCommand("/goal all tests in test/auth pass")).toEqual({ command: "goal", commandArg: "text" });
    expect(parseCommand("/goal clear")).toEqual({ command: "goal", commandArg: "clear" });
    expect(parseCommand("/goal")).toEqual({ command: "goal", commandArg: null });
    expect(parseCommand("/FAST on")).toEqual({ command: "fast", commandArg: "on" });
    expect(parseCommand("/plan\nadd login")).toEqual({ command: "plan", commandArg: "text" });
  });

  it("turns custom commands, skills and plugin commands into custom", () => {
    expect(parseCommand("/acme-deploy prod")).toEqual({ command: "custom", commandArg: "text" });
    expect(parseCommand("/my-plugin:review")).toEqual({ command: "custom", commandArg: null });
  });

  it("returns null for ordinary prompts and paths", () => {
    expect(parseCommand("fix the /goal bug")).toBeNull();
    expect(parseCommand("/Users/me/project を見て")).toBeNull();
    expect(parseCommand("/")).toBeNull();
    expect(parseCommand("// comment")).toBeNull();
    expect(parseCommand("")).toBeNull();
  });
});
