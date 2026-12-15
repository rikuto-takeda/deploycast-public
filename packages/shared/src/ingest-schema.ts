/**
 * CLI → 収集API（POST /v1/ingest）の送信データ。
 *
 * - 送るのはセッションの「その時点までの累計」。同じセッションを何度送っても、サーバーは recordedAt が新しいもので上書きする。
 *   送信の取りこぼしや再送があっても結果が変わらない
 * - 本文・パス・タイトルは含めない（数値メタデータとブランチ名だけ。ADR 0004）
 * - 知らない項目は捨てる（z.object は既定で余計なキーを取り除く）
 */
import { z } from "zod";
import { COMMAND_ARGS, COMMAND_NAMES } from "./commands.ts";
import { FRAMEWORK_NAMES } from "./frameworks.ts";
import { PROMPT_CHECKS } from "./prompt-intent.ts";
import { SUBSCRIPTION_PLANS } from "./subscriptions.ts";

/**
 * 2：ターンごとの使用量・自律度・却下の信号を追加（ADR 0007）。追加した項目はすべて省略でき、1 の送信もそのまま受け付ける
 * 3：コミットごとの手戻り（commitStats）を追加（ADR 0013）。省略でき、1・2 の送信もそのまま受け付ける
 * 4：ターンごとのモード・コマンド・推論設定（ADR 0014）と、自己修正の回数・やり直しの候補（ADR 0015）を追加。省略でき、1〜3 の送信もそのまま受け付ける
 * 5：エージェントの機能の申告（featureMarks）と、ターンの許可待ちの時間・最後の hook の時刻（ADR 0010 §5）を追加（ADR 0019）。省略でき、1〜4 の送信もそのまま受け付ける
 * 6：サブスクのプラン（subscription）を追加（ADR 0022）。省略でき、1〜5 の送信もそのまま受け付ける
 * 7：CLI の版（cliVersion）を追加（ADR 0033）。省略でき、1〜6 の送信もそのまま受け付ける
 * 8：記録ツールが見ていなかった間の利用（observedFrom、ターンの source）を追加（ADR 0034）。省略でき、1〜7 の送信もそのまま受け付ける
 */
export const INGEST_SCHEMA_VERSION = 8;

const MAX_TOKENS = 10_000_000_000;
const tokens = z.number().int().min(0).max(MAX_TOKENS);
const count = z.number().int().min(0).max(1_000_000);
const isoDateTime = z.iso.datetime({ offset: true });
const shortText = z.string().min(1).max(200);

/** 記録できるエージェント（Antigravity は ADR 0037） */
export const TOOL_NAMES = ["claude-code", "codex", "antigravity"] as const;
export type ToolName = (typeof TOOL_NAMES)[number];

export const usageStatusSchema = z.enum(["ok", "partial", "parse_failed"]);
export type UsageStatus = z.infer<typeof usageStatusSchema>;

/** モデルごとのトークン数（セッション開始からの累計） */
export const modelUsageSchema = z.object({
  modelId: shortText,
  /** transcript の usage.speed。単価の tier 判定に使う */
  speed: z.enum(["standard", "fast"]).default("standard"),
  /** transcript の usage.inference_geo */
  inferenceGeo: z.string().max(40).nullable().default(null),
  inputTokens: tokens,
  outputTokens: tokens,
  cacheReadTokens: tokens,
  cacheWrite5mTokens: tokens,
  cacheWrite1hTokens: tokens,
  thinkingTokens: tokens.nullable().default(null),
  /** API呼び出し回数（message.id の種類数） */
  requests: count,
});
export type ModelUsage = z.infer<typeof modelUsageSchema>;

/** ターン内の使用量（全モデル・サブエージェント込みの合計）。研究用の分解に使う（ADR 0007） */
export const turnUsageSchema = z.object({
  inputTokens: tokens,
  outputTokens: tokens,
  cacheReadTokens: tokens,
  /** 5分・1時間の合計 */
  cacheWriteTokens: tokens,
  requests: count,
  /** そのターンで一番大きかった1回の入力（入力＋キャッシュ読み＋キャッシュ書き）。文脈の膨らみを見る */
  maxContextTokens: tokens,
  /** うちサブエージェント分 */
  subagentRequests: count,
  subagentTokens: tokens,
  /** fast で処理した呼び出しの数（schemaVersion 4。ADR 0014） */
  fastRequests: count.optional(),
  /** ここから下は schemaVersion 5（ADR 0010 §7）。うち推論トークン（読めなければ null） */
  thinkingTokens: tokens.nullable().optional(),
  /** サブエージェント分の内訳（入力・キャッシュ読み込み・出力） */
  subagentInputTokens: tokens.optional(),
  subagentCacheReadTokens: tokens.optional(),
  subagentOutputTokens: tokens.optional(),
});
export type TurnUsage = z.infer<typeof turnUsageSchema>;

export const turnSchema = z.object({
  index: count,
  startedAt: isoDateTime,
  endedAt: isoDateTime.nullable(),
  /**
   * ここから下は schemaVersion 2。古い CLI からは来ないので省略可能にし、既定値は入れない
   * （「0回」と「記録していない」を区別するため。D1 では NULL になる）
   */
  /** プロンプト送信時の permission_mode（default / plan / acceptEdits / auto / dontAsk / bypassPermissions） */
  permissionMode: z.string().max(40).nullable().optional(),
  /** Stop を待たずに次のプロンプトが来た（ユーザーが中断した）。最後のターンはまだ分からないので false */
  interrupted: z.boolean().optional(),
  toolCalls: count.optional(),
  toolErrors: count.optional(),
  /** 実行を始めたが完了も失敗もしなかったツール呼び出し（ユーザーの拒否・中断） */
  toolsNotCompleted: count.optional(),
  /** ユーザーに許可を求めた回数（人の確認の回数） */
  permissionAsks: count.optional(),
  /** auto モードで自動的に拒否された回数 */
  autoDenials: count.optional(),
  /** transcript をターンに割り当てられなかったときは null */
  usage: turnUsageSchema.nullable().optional(),
  /**
   * ここから下は schemaVersion 4（ADR 0014）。
   * ターンを始めたコマンド。最初からあるコマンドの名前か custom。一覧にない名前は custom に置き換える（文章を保存しないため）
   */
  command: z.enum(COMMAND_NAMES).catch("custom").nullable().optional(),
  /** コマンドの引数。決まった言葉か、文章があったことを示す text */
  commandArg: z.enum(COMMAND_ARGS).catch("text").nullable().optional(),
  /** Plan モードのターン */
  planMode: z.boolean().optional(),
  /** Goal モードが動いていたターン（Claude Code は /goal <条件> で始まったターンだけ） */
  goalActive: z.boolean().optional(),
  /** ユーザーのプロンプトなしに続いた回数（Goal・Stop hook などによる自動の続き） */
  continuations: count.optional(),
  /** 推論設定（low / medium / high など）。読めなければ null */
  effort: z.string().max(20).nullable().optional(),
  /** AI の自己修正：失敗したツール呼び出しの後に、続けてツールを呼んだ回数（ADR 0015） */
  selfCorrections: count.optional(),
  /** プロンプトがやり直しの候補になったか（ADR 0015）。文章そのものはここには入れない */
  promptCheck: z.enum(PROMPT_CHECKS).optional(),
  /**
   * ここから下は schemaVersion 5。AI が動いていた時間を出すため（ADR 0010 §5）。
   * 許可を求めてから人が答えるまでの時間（秒）。ツールの実行時間が分かるときは除く
   */
  permissionWaitSeconds: count.optional(),
  /** そのターンで最後に hook が来た時刻。Stop が来なかった（中断した）ターンの終わりの目安 */
  lastEventAt: isoDateTime.nullable().optional(),
  /** コンテキストの圧縮の回数と、うち自動の圧縮（PreCompact の hook。ADR 0010 §7） */
  compactions: count.optional(),
  autoCompactions: count.optional(),
  /**
   * schemaVersion 8（ADR 0034）。ターンをどこから数えたか。hooks：プロンプトの知らせ。
   * transcript：記録ツールが見ていなかった間のプロンプトを、会話の記録の行の種類と時刻だけから数えたもの（hooks でしか分からない項目は送らない）
   */
  source: z.enum(["hooks", "transcript"]).optional(),
});

export const modelSwitchSchema = z.object({
  fromModel: shortText,
  toModel: shortText,
  switchedAt: isoDateTime,
});

export const failureSchema = z.object({
  /** StopFailure の error（rate_limit / billing_error など）。分類値だけで、メッセージ本文は送らない */
  kind: z.string().max(60),
  at: isoDateTime,
});

/**
 * リポジトリ全体の言語ごとの行数（ADR 0010 §1）。CLI が PC の中で数え、リポジトリごとに1日1回だけ送る。
 * ファイル名は送らない。行数の規則は lines.ts（LINES_RULES_VERSION）
 */
export const repoLinesSchema = z.object({
  headSha: z.string().regex(/^[0-9a-f]{7,64}$/),
  takenAt: isoDateTime,
  rulesVersion: shortText,
  /** 時間の上限などで、途中までしか数えられなかった */
  truncated: z.boolean(),
  languages: z
    .array(
      z.object({
        language: z.string().min(1).max(40),
        files: count,
        lines: z.number().int().min(0).max(1_000_000_000),
        /** うちテストのコード（files・lines に含まれる。行数の規則 2026-10-14.1 から。ADR 0029） */
        testFiles: count.optional(),
        testLines: z.number().int().min(0).max(1_000_000_000).optional(),
      }),
    )
    .max(200),
  /** 依存関係のファイルから判定したフレームワーク（一覧にある名前だけ。schemaVersion 5。ADR 0010 §7） */
  frameworks: z.array(z.enum(FRAMEWORK_NAMES)).max(50).optional(),
  frameworkRulesVersion: shortText.optional(),
});
export type RepoLines = z.infer<typeof repoLinesSchema>;

const sha = z.string().regex(/^[0-9a-f]{7,64}$/);

/**
 * コミットごとの手戻り（ADR 0013）。CLI が PC の中で git blame して数える。ファイルパスと行の中身は送らない。
 * 「手戻り」は、そのコミットが書き換えた・消した元の行のうち、書かれてから決まった日数（rulesVersion の決まり）以内の行
 */
export const commitStatSchema = z.object({
  sha,
  /** このコミットの author time */
  authoredAt: isoDateTime,
  linesAdded: count,
  linesDeleted: count,
  /** 変更したファイルの数（数えないファイルを除く。schemaVersion 5。ファイル名は送らない） */
  filesChanged: count.optional(),
  /** 書き換えた元の行のうち、日数以内に書かれた行の数（手戻り） */
  recentReplaced: count,
  /** それより古い行の数 */
  olderReplaced: count,
  /** 手戻りの行を書いた元のコミットごとの行数（行数の多い順） */
  origins: z.array(z.object({ sha, lines: count })).max(100),
  /** 上限（ファイル数・元のコミットの数）で、途中までしか数えられなかった */
  truncated: z.boolean(),
  rulesVersion: shortText,
  /** 言語ごとの追加・削除の行数（lines.ts の規則で除外したあと。ファイル名は送らない）。古い CLI からは来ない */
  langLines: z.array(z.object({ language: z.string().min(1).max(40), additions: count, deletions: count })).max(50).optional(),
});
export type CommitStat = z.infer<typeof commitStatSchema>;

export const featureMarkSchema = z.object({
  /** 申告したターン（turns の index） */
  turnIndex: count,
  /** 機能の番号（wbs_features.ordinal） */
  feature: z.number().int().min(1).max(10_000),
  kind: z.enum(["declare", "complete"]),
  at: isoDateTime,
});
export type FeatureMark = z.infer<typeof featureMarkSchema>;

export const sessionSnapshotSchema = z.object({
  sessionId: z.string().min(1).max(100),
  toolName: z.enum(TOOL_NAMES),
  toolVersion: shortText,
  /** SessionStart の model。transcript を読めなくても必ず埋める（読めなければ "unknown"） */
  modelId: shortText,
  startedAt: isoDateTime,
  endedAt: isoDateTime.nullable(),
  /** SessionEnd の reason */
  endReason: z.string().max(60).nullable(),
  /** SessionStart の source（startup / resume / clear / compact / fork） */
  startSource: z.string().max(40).nullable(),

  /** ユーザーごとの鍵による HMAC（§4.1.6）。リモートがなければ null */
  repoHmac: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  branch: z.string().max(255).nullable(),
  headCommit: z.string().regex(/^[0-9a-f]{7,64}$/).nullable(),
  commits: z.array(z.string().regex(/^[0-9a-f]{7,64}$/)).max(500),
  filesChanged: count,
  linesAdded: count,
  linesDeleted: count,

  toolCalls: count,
  toolErrors: count,
  userTurns: count,

  usageStatus: usageStatusSchema,
  usage: z.array(modelUsageSchema).max(50),
  turns: z.array(turnSchema).max(10_000),
  modelSwitches: z.array(modelSwitchSchema).max(1_000),
  failures: z.array(failureSchema).max(1_000),
  /** リポジトリ全体の行数（その日の最初のセッションだけ。古い CLI からは来ない） */
  repoLines: repoLinesSchema.nullable().optional(),
  /** コミットごとの手戻り（schemaVersion 3。古い CLI からは来ない） */
  commitStats: z.array(commitStatSchema).max(500).optional(),
  /** エージェントが MCP で申告した機能（schemaVersion 5。ADR 0019）。機能の番号・ターンの番号・種類・時刻だけ */
  featureMarks: z.array(featureMarkSchema).max(1_000).optional(),
  /** やり直しの候補のプロンプトを分類のために送る設定（deploycast prompt-text on|off）。schemaVersion 5 */
  promptTextEnabled: z.boolean().optional(),
  /** PC の設定ファイルから読んだサブスクのプランの名前（schemaVersion 6。ADR 0022）。読めなければ送らない。一覧にない値は other */
  subscription: z.enum(SUBSCRIPTION_PLANS).catch("other").optional(),
  /** 送ってきた DeployCast の CLI の版（schemaVersion 7。ADR 0033）。自動更新のない古い版の利用者を見つけるため */
  cliVersion: z
    .string()
    .max(40)
    .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
    .optional(),
  /**
   * このセッションで記録ツールが最初に hooks の知らせを受けた時刻（schemaVersion 8。ADR 0034）。
   * startedAt がこれより前なら、それまでの利用は記録ツールが見ていなかった（PC をつなぐ前に始めた会話など）
   */
  observedFrom: isoDateTime.nullable().optional(),

  recordedAt: isoDateTime,
});
export type SessionSnapshot = z.infer<typeof sessionSnapshotSchema>;

export const ingestRequestSchema = z.object({
  schemaVersion: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5), z.literal(6), z.literal(7), z.literal(8)]),
  sessions: z.array(sessionSnapshotSchema).min(1).max(20),
});
export type IngestRequest = z.infer<typeof ingestRequestSchema>;
