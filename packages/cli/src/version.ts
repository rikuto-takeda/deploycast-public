/** ビルドのときに package.json の版を埋め込む（scripts/build.mjs）。テストやソースから動かしたときは 0.0.0-dev */
declare const __DEPLOYCAST_CLI_VERSION__: string | undefined;

export const CLI_VERSION: string = typeof __DEPLOYCAST_CLI_VERSION__ === "string" ? __DEPLOYCAST_CLI_VERSION__ : "0.0.0-dev";

export { compareVersions } from "@deploycast/shared";
