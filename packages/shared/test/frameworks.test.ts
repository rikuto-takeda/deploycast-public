import { describe, expect, it } from "vitest";
import { FRAMEWORK_NAMES, frameworksIn, isManifest } from "../src/frameworks.ts";

describe("framework detection", () => {
  it("finds frameworks from dependency keys only, in known manifest files", () => {
    const pkg = JSON.stringify({ name: "react-ish-app", description: "uses vue in the readme", dependencies: { next: "^15", react: "^19" }, devDependencies: { vitest: "^4" } });
    expect(frameworksIn("apps/web/package.json", pkg).sort()).toEqual(["Next.js", "React", "Vitest"]);
    expect(frameworksIn("requirements.txt", "Django>=5\nflask-cors==4\ntorchvision\n").sort()).toEqual(["Django", "Flask"]);
    expect(frameworksIn("pom.xml", "<artifactId>spring-boot-starter-web</artifactId>")).toEqual(["Spring Boot"]);
    expect(frameworksIn("pubspec.yaml", "dependencies:\n  flutter:\n    sdk: flutter\n")).toEqual(["Flutter"]);
    expect(frameworksIn("go.mod", "require (\n\tgithub.com/gin-gonic/gin v1.10.0\n)")).toEqual(["Gin"]);
    expect(frameworksIn("package.json", "{broken")).toEqual([]);
  });

  it("only looks at manifest files outside node_modules and vendor", () => {
    expect(isManifest("package.json")).toBe(true);
    expect(isManifest("node_modules/x/package.json")).toBe(false);
    expect(isManifest("src/index.ts")).toBe(false);
    expect(FRAMEWORK_NAMES).toContain("Hono");
  });
});
