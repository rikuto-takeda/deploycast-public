/** 自動更新（ADR 0033）が入った CLI の最初の版。これより前の版（と、版を送ってこない CLI）には、1回だけの更新を案内する */
export const CLI_AUTO_UPDATE_SINCE = "0.1.7";

/** "1.2.3" と "1.2.10" のような版を比べる。a が新しければ正、同じなら 0。前リリース（-dev など）は同じ番号の正式版より古い */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const i = v.indexOf("-");
    const core = i === -1 ? v : v.slice(0, i);
    return { nums: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre: i === -1 ? null : v.slice(i + 1) };
  };
  const x = parse(a);
  const y = parse(b);
  for (let k = 0; k < 3; k++) {
    const d = (x.nums[k] ?? 0) - (y.nums[k] ?? 0);
    if (d !== 0) return d;
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === null) return 1;
  if (y.pre === null) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/** 自動更新のない古い CLI か（版を送ってこない CLI も古い） */
export function needsManualCliUpdate(cliVersion: string | null): boolean {
  return cliVersion === null || compareVersions(cliVersion, CLI_AUTO_UPDATE_SINCE) < 0;
}
