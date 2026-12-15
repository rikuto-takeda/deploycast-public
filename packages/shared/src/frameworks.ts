/**
 * フレームワークの判定（ADR 0010 §7）。CLI が PC の中で、リポジトリの依存関係のファイル（package.json など）から決める。
 * 送るのは、下の一覧にあるフレームワークの名前だけ（依存関係の一覧そのものや、ファイルの中身・パスは送らない）。
 * 一覧や判定のしかたを変えたら版を上げる
 */
export const FRAMEWORK_RULES_VERSION = "2026-10-08.1";

/** 依存関係のファイル（パスの末尾のファイル名）と、その中の依存の名前 → フレームワーク */
const RULES: { files: RegExp; deps: Record<string, string> }[] = [
  {
    files: /(^|\/)package\.json$/,
    deps: {
      react: "React",
      next: "Next.js",
      vue: "Vue",
      nuxt: "Nuxt",
      svelte: "Svelte",
      "@sveltejs/kit": "SvelteKit",
      "@angular/core": "Angular",
      "solid-js": "Solid",
      astro: "Astro",
      "@remix-run/react": "Remix",
      express: "Express",
      hono: "Hono",
      fastify: "Fastify",
      koa: "Koa",
      "@nestjs/core": "NestJS",
      electron: "Electron",
      "react-native": "React Native",
      expo: "Expo",
      tailwindcss: "Tailwind CSS",
      wrangler: "Cloudflare Workers",
      prisma: "Prisma",
      "@prisma/client": "Prisma",
      "drizzle-orm": "Drizzle",
      vitest: "Vitest",
      jest: "Jest",
      "@playwright/test": "Playwright",
    },
  },
  {
    files: /(^|\/)(requirements[^/]*\.txt|pyproject\.toml|Pipfile)$/,
    deps: { django: "Django", flask: "Flask", fastapi: "FastAPI", torch: "PyTorch", tensorflow: "TensorFlow", streamlit: "Streamlit", pytest: "pytest" },
  },
  { files: /(^|\/)Gemfile$/, deps: { rails: "Rails", sinatra: "Sinatra" } },
  { files: /(^|\/)composer\.json$/, deps: { "laravel/framework": "Laravel", "symfony/framework-bundle": "Symfony" } },
  { files: /(^|\/)go\.mod$/, deps: { "github.com/gin-gonic/gin": "Gin", "github.com/labstack/echo": "Echo", "github.com/gofiber/fiber": "Fiber" } },
  { files: /(^|\/)Cargo\.toml$/, deps: { "actix-web": "Actix Web", axum: "Axum", rocket: "Rocket", tauri: "Tauri" } },
  { files: /(^|\/)(pom\.xml|build\.gradle(\.kts)?)$/, deps: { "spring-boot": "Spring Boot" } },
  { files: /(^|\/)pubspec\.yaml$/, deps: { flutter: "Flutter" } },
];

export const FRAMEWORK_NAMES = [...new Set(RULES.flatMap((r) => Object.values(r.deps)))].sort() as [string, ...string[]];

/** 依存関係のファイルか（CLI が読むファイルを選ぶのに使う） */
export function isManifest(path: string): boolean {
  return !/(^|\/)(node_modules|vendor)\//.test(path) && RULES.some((r) => r.files.test(path));
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** 1つの依存関係のファイルの中身から、フレームワークの名前を出す */
export function frameworksIn(path: string, text: string): string[] {
  const found = new Set<string>();
  for (const r of RULES) {
    if (!r.files.test(path)) continue;
    if (path.endsWith(".json")) {
      // package.json・composer.json：依存のキーだけを見る
      let deps: Record<string, unknown> = {};
      try {
        const j = JSON.parse(text) as Record<string, unknown>;
        for (const k of ["dependencies", "devDependencies", "peerDependencies", "require", "require-dev"]) {
          const v = j[k];
          if (typeof v === "object" && v !== null) deps = { ...deps, ...(v as Record<string, unknown>) };
        }
      } catch {
        continue;
      }
      for (const [dep, name] of Object.entries(r.deps)) if (dep in deps) found.add(name);
      continue;
    }
    // そのほか：依存の名前が単語として出てくるか（行頭・引用符・空白・XML のタグのあと）。後ろの「-」は spring-boot-starter・django-xxx などの関連パッケージ
    for (const [dep, name] of Object.entries(r.deps)) {
      if (new RegExp(`(^|["'\\s/:=>])${escape(dep)}([-"'\\s=<>~!:@\\[,;)]|$)`, "im").test(text)) found.add(name);
    }
  }
  return [...found];
}
