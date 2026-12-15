/**
 * 運営者の研究用データ（ACEM の検証。ADR 0011 §4）。/admin の画面と、JSON・CSV の書き出しの両方で使う。
 * 機能の名前と説明は、ここで復号する。外部に出すベンチマークには使わない（名前を含むため）
 */
import { all, first } from "../db.ts";
import { decrypt, hmacSha256Hex } from "../lib/crypto.ts";
import { costOf, evaluateEstimates, gammaProgress, paperMediumCount, type InputMix, inputTokenTotals, loadGammaSample, type MethodScore, pickInputMix, projectMainModel } from "./gamma.ts";
import { complexityClass, COMPLEXITY_RULES_VERSION } from "./complexity.ts";
import { unadjustedFp } from "./prompt.ts";
import { fpFactors, loadProjectSizes, type FpFactor, type ResearchProjectSize } from "./project-size.ts";

/** 1回に読み込む機能の上限 */
export const MAX_FEATURES = 5000;
export const ESTIMATE_METHODS = ["bottomup", "fp_simple", "fp_acem", "fp_acem_paper", "sp", "sp_acem_paper", "prompt"] as const;

export interface EstimateRow {
  feature_id: string;
  method: string;
  gamma_version_id: string | null;
  est_tokens_in: number | null;
  est_tokens_out: number | null;
  est_cost_micro: number | null;
  pricing_model_id: string | null;
  rf: number | null;
  cf: number | null;
  before_start: number;
  estimated_at: string;
  /** プロンプト回数の見積もり（method = prompt）だけ：X回 */
  est_prompts?: number | null;
}

export interface FeatureSize {
  recordedAt: string;
  /** estimated：AI が出した値。recovered：上書きで消えた値を見積もりから逆算した値（内訳なし）。lost：消えて戻せない */
  source: "estimated" | "recovered" | "lost";
  /** 調整前 FP */
  fp: number | null;
  storyPoints: number | null;
  fpDetail: { ei: number; eo: number; eq: number; ilf: number; eif: number; complexity: string } | null;
}

/**
 * 記録の状態（ADR 0036 §1）。保存せず、書き出すたびに計算する。
 * recorded：プロンプトが割り当てられている ／ unassigned：0回だが、記録が始まったあとにその機能の作業の跡がある（割り当て漏れ）／
 * unrecorded：0回で、記録が始まったあとの作業の跡もない（記録を始める前に実装した機能）
 */
export type RecordingStatus = "recorded" | "unassigned" | "unrecorded";

/**
 * 記録の状態を決める。recordingStart は、そのリポジトリで記録ツールが最初に見たプロンプトの時刻（会話の記録から後で数えた分は含めない）。
 * lastWorkAt は、その機能に対応づいたコミット（行の一部が当たったものを含む）の最後の時刻。marks はエージェントの申告の数
 */
export function recordingStatus(prompts: number | null, recordingStart: string | null, lastWorkAt: string | null, marks: number): RecordingStatus {
  if ((prompts ?? 0) > 0) return "recorded";
  if (recordingStart === null) return "unrecorded";
  if (marks > 0 || (lastWorkAt !== null && lastWorkAt >= recordingStart)) return "unassigned";
  return "unrecorded";
}

/** IFPUG の手順で数え直した FP（ADR 0035）。これまでの FP（sizes）とは別に、数え直すたびに1つ */
export interface IfpugSize {
  measuredAt: string;
  methodVersion: string;
  /** initial：最初の WBS のあと ／ update：差分のあと ／ backfill：運営者があとから数え直した */
  trigger: string;
  fp: number;
  ei: number;
  eo: number;
  eq: number;
  ilf: number;
  eif: number;
  /** 画面の数と見た目の作り込みの度合い（ADR 0036 §3）。前の版で数えたものは null */
  screens: number | null;
  designLevel: string | null;
}

export interface ResearchFeature {
  id: string;
  /** リポジトリ名（運営者の画面だけで使う。書き出し（exportView）では匿名のプロジェクトIDに置き換える） */
  project: string;
  /** 匿名のプロジェクトID */
  projectAnonId: string;
  /** この機能で作業した開発者の匿名ID（プロンプトの割り当てから） */
  developers: string[];
  /** 状態の履歴（feature_state_events）から出したもの。履歴がまだなければ null */
  history: FeatureHistory | null;
  /**
   * 規模（調整前 FP・SP）の履歴（wbs_feature_sizes。ADR 0010 §7）。古い順。先頭が最初に AI が出した値。
   * 要件定義書の差分で見積もりが変わるたびに増える。fp・storyPoints は今の値（上の fp・storyPoints）と違うことがある
   */
  sizes: FeatureSize[];
  /** IFPUG の手順で数え直した FP（ADR 0035）。古い順。まだ数えていなければ空 */
  ifpug: IfpugSize[];
  /** 記録の状態（ADR 0036 §1）。1機能あたりのプロンプト回数の分析では unrecorded を外す */
  recording: RecordingStatus;
  /**
   * 記録の抜け（feature_coverage。ADR 0021）。この機能のコミットのうち、DeployCast で記録していない人の分。
   * commitsUnrecorded が 0 より大きい機能は、実績（actual）が欠けている。コミットがまだなければ null
   */
  coverage: {
    commits: number;
    commitsUnrecorded: number;
    commitsUnrecordedAi: number;
    commitsUnknownAuthor: number;
    authors: number;
    authorsUnrecorded: number;
  } | null;
  ordinal: number;
  name: string | null;
  description: string | null;
  domain: string | null;
  startedAtEstimate: boolean;
  fp: number | null;
  /** 複雑度区分 A／B／C（FP の固定の区切り。estimate/complexity.ts） */
  complexity: "A" | "B" | "C" | null;
  fpDetail: { ei: number; eo: number; eq: number; ilf: number; eif: number; complexity: string } | null;
  storyPoints: number | null;
  bottomupMinutes: number | null;
  bottomupTokensIn: number | null;
  bottomupTokensOut: number | null;
  userState: string | null;
  autoDoneAt: string | null;
  completedAt: string | null;
  finalizedAt: string | null;
  removedAt: string | null;
  /** 研究データから外した日時と理由（実績は残すが、確定させない） */
  researchExcludedAt: string | null;
  researchExcludedReason: string | null;
  actual: {
    sessions: number;
    activeSeconds: number;
    tokensIn: number;
    tokensOut: number;
    costMicro: number;
    baseTokensIn: number;
    baseTokensOut: number;
    baseKnown: boolean;
    mainModel: string | null;
    firstActivityAt: string | null;
    lastActivityAt: string | null;
    /** プロンプト（ターン）の数と内訳。新規は分類の記録がなければ null */
    prompts: number | null;
    promptsNew: number | null;
    promptsHumanFix: number | null;
    promptsSpecChange: number | null;
    /** 1プロンプトあたりのトークン（入力＋キャッシュ＋出力） */
    tokensPerPrompt: { mean: number; median: number; sd: number } | null;
    requestsPerPrompt: number | null;
    /** 監督時間（秒） */
    supervise: { count: number; totalSeconds: number; median: number; sd: number } | null;
    /** AI が動いていた時間（秒。許可待ちを除く）と、その内訳 */
    ai: { seconds: number; permissionWaitSeconds: number; estimatedTurns: number; unknownTurns: number } | null;
    /** 変更したファイルの数（コミットごとの数の合計）、推論トークン、コンテキストの圧縮の回数（うち自動） */
    filesChanged: number | null;
    thinkingTokens: number | null;
    compactions: number | null;
    autoCompactions: number | null;
    linesAdded: number | null;
    linesDeleted: number | null;
    langLines: { language: string; additions: number; deletions: number }[];
  } | null;
  /** 着手前に出した見積もりのうち、方法ごとに最後のもの（検証に使う値） */
  latestBeforeStart: Partial<Record<string, EstimateRow>>;
  /** 見積もりの全部の履歴 */
  estimates: EstimateRow[];
  /** 方法ごとの見積もりの金額（latestBeforeStart を金額にしたもの） */
  estCost: Partial<Record<string, EstimatedCost>>;
}

export interface EstimatedCost {
  micro: number;
  /** 見積もった時点ではモデルが分からず、あとから実績の主なモデルの単価で換算した */
  repriced: boolean;
}

/** 状態の履歴からの値 */
export interface FeatureHistory {
  /** 最初に作業中（または完了候補・完了）になった時刻 */
  startedAt: string | null;
  /** 完了になった回数と、最初・最後の完了 */
  completions: number;
  firstDoneAt: string | null;
  lastDoneAt: string | null;
  /** 最後の完了の根拠（user / issue / agent / auto） */
  lastDoneSource: string | null;
  /** 完了のあとに作業中（完了候補を含む）へ戻った回数 */
  reopenCount: number;
  /** 完了候補になったことがあるか、そのあとユーザーが確認して完了にしたか */
  wasCandidate: boolean;
  confirmedByUser: boolean;
}

/** 開発者（匿名ID）。研究への同意は利用規約への同意（第5条）で取る */
export interface ResearchDeveloper {
  anonId: string;
  role: string | null;
  aiToolExperience: string | null;
  stackFamiliarity: string | null;
  engineerYears: string | null;
  /** 開発に使う AI の支払い方（subscription / api / both） */
  aiBilling: string | null;
  surveyAnsweredAt: string | null;
  /** アンケートに答えた（答え直した）回数 */
  surveyAnswers: number;
  /** やり直しの候補のプロンプトを分類（Jev）のために送る設定の、最後のセッションの時点の値。記録がなければ null */
  promptTextEnabled: boolean | null;
  /** 研究への同意（利用規約への最初の同意）の版と日時。同意がなければ null */
  consentTermsVersion: string | null;
  consentAt: string | null;
}

/** 見積もりを金額にするときの単価（100万トークンあたり、マイクロドル）。入力はキャッシュの割合で分けた実質の単価 */
export interface ProjectPricing {
  model: string;
  inputPerMtok: number;
  /** キャッシュの割引を入れない、入力の単価 */
  listInputPerMtok: number;
  outputPerMtok: number;
  /** 入力のうちキャッシュの読み込みの割合（実績から。なければ null） */
  cacheReadShare: number | null;
}

/** プロジェクト（匿名ID）。計測を始めた日は、そのリポジトリで最初にセッションを受け取った日（途中から入れたかは、作った日と比べて分かる） */
export interface ResearchProject {
  anonId: string;
  defaultBranch: string | null;
  repoCreatedAt: string | null;
  primaryLanguage: string | null;
  measureStartedAt: string | null;
  firstWbsAt: string | null;
  sessions: number;
  /** 依存関係のファイルから判定したフレームワーク（最後の記録） */
  frameworks: string[];
  /** セッションの AI の利用料の合計（API の料金で換算。読み取れなかったセッションは入らない） */
  aiCostMicro: number;
  /** そのうち、どの機能にも割り当てられなかった分（一覧にない作業。ADR 0030） */
  unlistedCostMicro: number;
}

export interface ResearchData {
  generatedAt: string;
  developers: ResearchDeveloper[];
  projects: ResearchProject[];
  counts: Record<string, number>;
  scores: MethodScore[];
  gammas: Record<string, unknown>[];
  /** γ（全体）の計算に使える確定した機能の数。計算と同じ条件で数える（MIN_SAMPLE 件で計算が始まる） */
  gammaProgress: { kind: "simple" | "acem" | "paper"; unit: "fp" | "sp"; n: number }[];
  /** 論文どおりの SP の γ に使える、中くらいの複雑度の機能の数（3件で計算する） */
  paperSpMedium: number;
  /** リポジトリ（名前）ごとの、見積もりを金額にするときの単価（今の値。研究の画面で式と数値を見せるため） */
  pricing: Record<string, ProjectPricing>;
  features: ResearchFeature[];
  wbsVersions: Record<string, unknown>[];
  /** 要件定義書の差分の確認（直近200件。更新しなかった理由も入る） */
  wbsChecks: Record<string, unknown>[];
  forecasts: Record<string, unknown>[];
  aiUsage: Record<string, unknown>[];
  classification: ClassificationStats;
  /** 予測モデルの版（新しい順に5つ） */
  predictionModels: Record<string, unknown>[];
  /** 終了したプロジェクトの規模（最後の行数と FP）と、言語ごとの FP の係数（ADR 0029） */
  projectSizes: ResearchProjectSize[];
  fpFactors: FpFactor[];
}

/** 分類の当たり具合（フェーズ5）。ルールと Jev の一致、Jev で埋めた数、エージェントの申告と WBS の分野の一致 */
export interface ClassificationStats {
  fields: { field: "task_type" | "domain"; items: number; ruleDecided: number; jevAnswered: number; bothDecided: number; agree: number }[];
  /** ルールで決まらず、Jev の値で埋めた Issue・PR の数 */
  filledByJev: number;
  agent: { reports: number; domainCompared: number; domainAgree: number; taskTypes: { taskType: string; n: number }[] };
}

const COUNT_QUERIES: [string, string][] = [
  ["projects", "SELECT COUNT(*) AS n FROM projects"],
  ["users", "SELECT COUNT(*) AS n FROM users"],
  ["sessions", "SELECT COUNT(*) AS n FROM sessions"],
  ["sessionTurns", "SELECT COUNT(*) AS n FROM session_turns"],
  // 記録ツールが見ていなかった間の利用（ADR 0034）。開始が見始めた時刻より60秒以上前のセッション
  ["sessionsUnobserved", "SELECT COUNT(*) AS n FROM sessions WHERE observed_from IS NOT NULL AND julianday(observed_from) - julianday(started_at) > 60.0 / 86400"],
  ["turnsFromTranscript", "SELECT COUNT(*) AS n FROM session_turns WHERE source = 'transcript'"],
  // ADR 0034 より前の CLI から届いた、使用量があるのにプロンプトが1つもないセッション（つなぐ前の会話を閉じた・再開したもの。日時とプロンプトが欠けている）
  [
    "sessionsUsageNoPrompts",
    "SELECT COUNT(*) AS n FROM sessions s WHERE s.observed_from IS NULL AND s.tokens_in > 0 AND NOT EXISTS (SELECT 1 FROM session_turns t WHERE t.session_id = s.id)",
  ],
  ["pullRequests", "SELECT COUNT(*) AS n FROM pull_requests"],
  ["wbsVersionsOk", "SELECT COUNT(*) AS n FROM wbs_versions WHERE status = 'ok'"],
  ["wbsVersionsFailed", "SELECT COUNT(*) AS n FROM wbs_versions WHERE status = 'failed'"],
  ["features", "SELECT COUNT(*) AS n FROM wbs_features WHERE removed_at IS NULL"],
  ["featuresWithActivity", "SELECT COUNT(*) AS n FROM feature_actuals WHERE sessions > 0"],
  ["featuresCompleted", "SELECT COUNT(*) AS n FROM wbs_features WHERE removed_at IS NULL AND (completed_at IS NOT NULL OR user_state = 'done')"],
  ["featuresFinalized", "SELECT COUNT(*) AS n FROM wbs_features WHERE finalized_at IS NOT NULL"],
  ["featuresFinalizedBaseKnown", "SELECT COUNT(*) AS n FROM wbs_features f JOIN feature_actuals a ON a.feature_id = f.id WHERE f.finalized_at IS NOT NULL AND a.base_known = 1"],
  ["estimatesBeforeStart", "SELECT COUNT(*) AS n FROM feature_estimates WHERE before_start = 1"],
  ["commitLinks", "SELECT COUNT(*) AS n FROM commit_feature_links"],
  ["taskLinks", "SELECT COUNT(*) AS n FROM task_feature_links"],
  ["forecasts", "SELECT COUNT(*) AS n FROM forecasts"],
  // 終了したプロジェクト（ADR 0029）
  ["projectsCompleted", "SELECT COUNT(*) AS n FROM project_sizes WHERE finalized_at IS NULL"],
  ["projectsMeasuring", "SELECT COUNT(*) AS n FROM project_sizes WHERE measure_status IN ('pending', 'running')"],
  ["projectsMeasured", "SELECT COUNT(*) AS n FROM project_sizes WHERE measure_status = 'done'"],
  ["projectsMeasureFailed", "SELECT COUNT(*) AS n FROM project_sizes WHERE measure_status = 'failed'"],
];

export async function loadResearchData(env: Env, now: string): Promise<ResearchData> {
  const [countRows, scores, gammas, features, estimates, wbsVersions, forecasts, aiUsage, classRows, filled, agentRows, predictionModels, stateRows, devRows, developerRows, projectRows, sizeRows] = await Promise.all([
    Promise.all(COUNT_QUERIES.map(async ([k, q]) => [k, (await first<{ n: number }>(env.DB, q))?.n ?? 0] as const)),
    evaluateEstimates(env.DB),
    all<Record<string, unknown>>(
      env.DB,
      `SELECT g.* FROM gamma_versions g
        WHERE g.computed_at = (SELECT MAX(x.computed_at) FROM gamma_versions x WHERE x.kind = g.kind AND x.unit = g.unit AND x.group_key = g.group_key)
        ORDER BY g.kind, g.unit, g.group_key`,
    ),
    all<FeatureDbRow>(
      env.DB,
      `SELECT f.id, p.full_name AS project, p.id AS project_id, f.ordinal, f.name_enc, f.description_enc, f.domain, f.started_at_estimate,
              f.fp_ei, f.fp_eo, f.fp_eq, f.fp_ilf, f.fp_eif, f.fp_complexity, f.story_points,
              f.bottomup_minutes, f.bottomup_tokens_in, f.bottomup_tokens_out,
              f.user_state, f.auto_done_at, f.completed_at, f.finalized_at, f.removed_at, f.research_excluded_at, f.research_excluded_reason,
              a.feature_id AS a_id, a.sessions, a.active_seconds, a.tokens_in, a.tokens_out, a.cost_micro, a.base_tokens_in, a.base_tokens_out, a.base_known,
              a.main_model, a.first_activity_at, a.last_activity_at,
              a.turns, a.turns_new, a.turns_human_fix, a.turns_spec_change, a.turn_tokens_mean, a.turn_tokens_median, a.turn_tokens_sd,
              a.turn_requests_mean, a.supervise_count, a.supervise_seconds, a.supervise_median, a.supervise_sd,
              a.ai_seconds, a.ai_permission_wait_seconds, a.ai_turns_estimated, a.ai_turns_unknown,
              a.files_changed, a.thinking_tokens, a.compactions, a.auto_compactions,
              a.lines_added, a.lines_deleted, a.lang_lines,
              c.commits AS cov_commits, c.commits_unrecorded AS cov_unrecorded, c.commits_unrecorded_ai AS cov_unrecorded_ai,
              c.commits_unknown_author AS cov_unknown, c.authors AS cov_authors, c.authors_unrecorded AS cov_authors_unrecorded
         FROM wbs_features f JOIN projects p ON p.id = f.project_id LEFT JOIN feature_actuals a ON a.feature_id = f.id
         LEFT JOIN feature_coverage c ON c.feature_id = f.id
        ORDER BY p.full_name, f.ordinal LIMIT ?`,
      MAX_FEATURES,
    ),
    all<EstimateRow>(env.DB, "SELECT * FROM feature_estimates ORDER BY feature_id, method, estimated_at"),
    all<Record<string, unknown>>(
      env.DB,
      `SELECT v.id, p.full_name AS project, p.id AS project_id, v.created_at, v.kind, v.source_commit_sha, v.source_committed_at, v.docs_count, v.docs_bytes, v.docs_chars,
              v.open_issues_count, v.model_id, v.prompt_version, v.discover_rules_version, v.status, v.error_kind,
              (SELECT COUNT(*) FROM wbs_version_changes c WHERE c.wbs_version_id = v.id AND c.change = 'added') AS features_added,
              (SELECT COUNT(*) FROM wbs_version_changes c WHERE c.wbs_version_id = v.id AND c.change = 'changed') AS features_changed,
              (SELECT COUNT(*) FROM wbs_version_changes c WHERE c.wbs_version_id = v.id AND c.change = 'removed') AS features_removed,
              (SELECT COUNT(*) FROM llm_usage u WHERE u.wbs_version_id = v.id) AS llm_calls,
              (SELECT SUM(u.input_tokens) FROM llm_usage u WHERE u.wbs_version_id = v.id) AS llm_input_tokens,
              (SELECT SUM(u.output_tokens) FROM llm_usage u WHERE u.wbs_version_id = v.id) AS llm_output_tokens,
              (SELECT SUM(u.cost_micro) FROM llm_usage u WHERE u.wbs_version_id = v.id) AS llm_cost_micro
         FROM wbs_versions v JOIN projects p ON p.id = v.project_id ORDER BY v.created_at DESC LIMIT 500`,
    ),
    all<Record<string, unknown>>(
      env.DB,
      `SELECT p.full_name AS project, p.id AS project_id, f.as_of, f.method_version, f.spent_micro, f.remaining_micro, f.remaining_basis, f.days_left, f.open_tasks, f.done_tasks,
              f.days_basis, f.remaining_work_days, f.remaining_work_hours, f.work_frequency, f.weekday_profile, f.pace_learned, f.hours_per_workday,
              f.fp_per_workday, f.prompts_per_fp, f.seconds_per_prompt, f.done_fp, f.open_fp, f.worked_days, f.start_date,
              f.projected_finish, f.deadline_on, f.deadline_source, f.days_left_spend,
              f.evm_baseline_id, f.bac_ai_micro, f.pv_ai_micro, f.ev_ai_micro, f.bac_human_seconds, f.pv_human_seconds, f.ev_human_seconds, f.ac_human_seconds, f.prompt_rates
         FROM forecasts f JOIN projects p ON p.id = f.project_id ORDER BY f.as_of DESC, p.full_name LIMIT 2000`,
    ),
    all<Record<string, unknown>>(
      env.DB,
      `SELECT purpose, model_id, COUNT(*) AS calls, SUM(input_tokens) AS input_tokens, SUM(cache_read_tokens) AS cache_read_tokens,
              SUM(cache_write_tokens) AS cache_write_tokens, SUM(output_tokens) AS output_tokens, SUM(cost_micro) AS cost_micro
         FROM llm_usage GROUP BY purpose, model_id ORDER BY cost_micro DESC`,
    ),
    all<{ project_id: string; kind: string; number: number; source: string; task_type: string | null; domain: string | null }>(
      env.DB,
      "SELECT project_id, kind, number, source, task_type, domain FROM task_classifications",
    ),
    all<{ field: string; n: number }>(
      env.DB,
      `SELECT 'all' AS field, COUNT(*) AS n FROM (SELECT 1 FROM issues WHERE classified_by = 'jev' UNION ALL SELECT 1 FROM pull_requests WHERE classified_by = 'jev')`,
    ),
    all<{ task_type: string | null; agent_domain: string | null; wbs_domain: string | null }>(
      env.DB,
      `SELECT r.task_type, r.domain AS agent_domain, f.domain AS wbs_domain FROM agent_reports r JOIN wbs_features f ON f.id = r.feature_id WHERE r.kind = 'complete'`,
    ),
    all<Record<string, unknown>>(
      env.DB,
      "SELECT kind, features, train_size, test_size, mmre, mdmre, pred25, method_version, trained_at FROM prediction_models ORDER BY trained_at DESC LIMIT 5",
    ),
    all<{ feature_id: string; state: string; source: string; at: string }>(env.DB, "SELECT feature_id, state, source, at FROM feature_state_events ORDER BY feature_id, id"),
    all<{ feature_id: string; user_id: string }>(
      env.DB,
      "SELECT DISTINCT t.feature_id, s.user_id FROM turn_features t JOIN sessions s ON s.id = t.session_id WHERE t.feature_id IS NOT NULL",
    ),
    all<{
      id: string;
      role: string | null;
      ai_tool_experience: string | null;
      stack_familiarity: string | null;
      engineer_years: string | null;
      ai_billing: string | null;
      answered_at: string | null;
      answers: number;
      prompt_text_enabled: number | null;
      terms_version: string | null;
      accepted_at: string | null;
    }>(
      env.DB,
      `SELECT u.id, s.role, s.ai_tool_experience, s.stack_familiarity, s.engineer_years, s.ai_billing, s.answered_at,
              (SELECT COUNT(*) FROM user_surveys z WHERE z.user_id = u.id AND z.skipped = 0) AS answers,
              (SELECT x.prompt_text_enabled FROM sessions x WHERE x.user_id = u.id AND x.prompt_text_enabled IS NOT NULL ORDER BY x.started_at DESC LIMIT 1) AS prompt_text_enabled,
              t.terms_version, t.accepted_at
         FROM users u
         LEFT JOIN user_surveys s ON s.user_id = u.id AND s.answered_at = (SELECT MAX(x.answered_at) FROM user_surveys x WHERE x.user_id = u.id)
         LEFT JOIN terms_acceptances t ON t.user_id = u.id AND t.accepted_at = (SELECT MIN(y.accepted_at) FROM terms_acceptances y WHERE y.user_id = u.id)
        ORDER BY u.id`,
    ),
    all<{ id: string; default_branch: string | null; repo_created_at: string | null; primary_language: string | null; measure_started_at: string | null; first_wbs_at: string | null; sessions: number; frameworks: string | null; ai_cost: number; feature_cost: number }>(
      env.DB,
      `SELECT p.id, p.default_branch, p.repo_created_at, p.primary_language,
              (SELECT MIN(s.started_at) FROM sessions s WHERE s.project_id = p.id) AS measure_started_at,
              (SELECT MIN(v.created_at) FROM wbs_versions v WHERE v.project_id = p.id AND v.status = 'ok') AS first_wbs_at,
              (SELECT COUNT(*) FROM sessions s WHERE s.project_id = p.id) AS sessions,
              (SELECT COALESCE(SUM(s.cost_microusd_equiv), 0) FROM sessions s WHERE s.project_id = p.id) AS ai_cost,
              (SELECT COALESCE(SUM(a.cost_micro), 0) FROM feature_actuals a WHERE a.project_id = p.id) AS feature_cost,
              (SELECT GROUP_CONCAT(r.framework, '|') FROM repo_frameworks r
                WHERE r.project_id = p.id AND r.taken_at = (SELECT MAX(y.taken_at) FROM repo_frameworks y WHERE y.project_id = p.id)) AS frameworks
         FROM projects p ORDER BY p.id`,
    ),
    all<SizeDbRow>(
      env.DB,
      `SELECT feature_id, recorded_at, source, fp_ei, fp_eo, fp_eq, fp_ilf, fp_eif, fp_complexity, fp, story_points
         FROM wbs_feature_sizes ORDER BY feature_id, recorded_at`,
    ),
  ]);
  const ifpugRows = await all<{
    feature_id: string;
    created_at: string;
    method_version: string;
    trigger: string;
    fp: number;
    ei: number;
    eo: number;
    eq: number;
    ilf: number;
    eif: number;
    screens: number | null;
    design_level: string | null;
  }>(
    env.DB,
    `SELECT c.feature_id, m.created_at, m.method_version, m.trigger, c.fp, c.ei, c.eo, c.eq, c.ilf, c.eif, c.screens, c.design_level
       FROM feature_fp_counts c JOIN fp_measurements m ON m.id = c.measurement_id
      WHERE m.status = 'ok' ORDER BY c.feature_id, m.created_at`,
  );
  // 記録の状態（ADR 0036 §1）に使う：リポジトリごとの記録の始まりと、機能ごとの作業の跡
  const [startRows, workRows] = await Promise.all([
    all<{ project_id: string; start: string }>(
      env.DB,
      `SELECT s.project_id, MIN(t.started_at) AS start FROM session_turns t JOIN sessions s ON s.id = t.session_id
        WHERE s.project_id IS NOT NULL AND COALESCE(t.source, 'hooks') = 'hooks' GROUP BY s.project_id`,
    ),
    all<{ feature_id: string; last_work_at: string | null; marks: number }>(
      env.DB,
      `SELECT f.id AS feature_id,
              MAX(COALESCE((SELECT MAX(l.committed_at) FROM commit_feature_links l WHERE l.feature_id = f.id), ''),
                  COALESCE((SELECT MAX(l.committed_at) FROM commit_feature_lines x JOIN commit_feature_links l ON l.project_id = x.project_id AND l.sha = x.sha
                             WHERE x.feature_id = f.id), '')) AS last_work_at,
              (SELECT COUNT(*) FROM session_feature_marks m WHERE m.feature_id = f.id) AS marks
         FROM wbs_features f`,
    ),
  ]);
  const recordingStart = new Map(startRows.map((r) => [r.project_id, r.start]));
  const workByFeature = new Map(workRows.map((r) => [r.feature_id, { lastWorkAt: r.last_work_at === "" ? null : r.last_work_at, marks: r.marks }]));
  const ifpugByFeature = new Map<string, IfpugSize[]>();
  for (const r of ifpugRows) {
    const v: IfpugSize = { measuredAt: r.created_at, methodVersion: r.method_version, trigger: r.trigger, fp: r.fp, ei: r.ei, eo: r.eo, eq: r.eq, ilf: r.ilf, eif: r.eif, screens: r.screens, designLevel: r.design_level };
    ifpugByFeature.set(r.feature_id, [...(ifpugByFeature.get(r.feature_id) ?? []), v]);
  }
  const anon = anonymizer(env.ENCRYPTION_KEY);
  const projectSizes = await loadProjectSizes(env.DB, anon);
  const statesByFeature = new Map<string, { state: string; source: string; at: string }[]>();
  for (const r of stateRows) statesByFeature.set(r.feature_id, [...(statesByFeature.get(r.feature_id) ?? []), r]);
  const sizesByFeature = new Map<string, FeatureSize[]>();
  for (const r of sizeRows) sizesByFeature.set(r.feature_id, [...(sizesByFeature.get(r.feature_id) ?? []), toSize(r)]);
  const devsByFeature = new Map<string, string[]>();
  for (const r of devRows) devsByFeature.set(r.feature_id, [...(devsByFeature.get(r.feature_id) ?? []), await anon("user", r.user_id)]);
  const withProjectAnon = async (rows: Record<string, unknown>[]) =>
    Promise.all(rows.map(async ({ project_id, ...r }) => ({ ...r, projectAnonId: await anon("project", String(project_id)) })));

  const byFeature = new Map<string, EstimateRow[]>();
  for (const e of estimates) byFeature.set(e.feature_id, [...(byFeature.get(e.feature_id) ?? []), e]);
  const decryptOrNull = async (v: string | null) => {
    if (v === null) return null;
    try {
      return await decrypt(env.ENCRYPTION_KEY, v);
    } catch {
      return null;
    }
  };

  const inputTotals = await inputTokenTotals(env.DB);
  const sample = await loadGammaSample(env.DB, now);
  const pricing: Record<string, ProjectPricing> = {};
  for (const [name, id] of new Map(features.map((f) => [f.project, f.project_id]))) {
    const model = await projectMainModel(env.DB, id);
    if (model === null) continue;
    const mix = pickInputMix(inputTotals, id, model);
    const input = costOf(1_000_000, 0, model, now, mix);
    const list = costOf(1_000_000, 0, model, now);
    const output = costOf(0, 1_000_000, model, now);
    if (input === null || list === null || output === null) continue;
    pricing[name] = { model, inputPerMtok: input, listInputPerMtok: list, outputPerMtok: output, cacheReadShare: mix?.cacheRead ?? null };
  }
  return {
    pricing,
    generatedAt: now,
    classification: classificationStats(classRows, filled[0]?.n ?? 0, agentRows),
    predictionModels,
    projectSizes,
    fpFactors: fpFactors(projectSizes),
    counts: Object.fromEntries(countRows),
    scores,
    gammas,
    gammaProgress: gammaProgress(sample),
    paperSpMedium: paperMediumCount(sample),
    features: await Promise.all(
      features.map(async (f) => ({
        ...toFeature(f, byFeature.get(f.id) ?? [], await decryptOrNull(f.name_enc), await decryptOrNull(f.description_enc), inputTotals),
        projectAnonId: await anon("project", f.project_id),
        developers: [...(devsByFeature.get(f.id) ?? [])].sort(),
        history: featureHistory(statesByFeature.get(f.id) ?? []),
        sizes: sizesByFeature.get(f.id) ?? [],
        ifpug: ifpugByFeature.get(f.id) ?? [],
        recording: recordingStatus(
          f.turns,
          recordingStart.get(f.project_id) ?? null,
          workByFeature.get(f.id)?.lastWorkAt ?? null,
          workByFeature.get(f.id)?.marks ?? 0,
        ),
        coverage:
          f.cov_commits === null
            ? null
            : {
                commits: f.cov_commits,
                commitsUnrecorded: f.cov_unrecorded ?? 0,
                commitsUnrecordedAi: f.cov_unrecorded_ai ?? 0,
                commitsUnknownAuthor: f.cov_unknown ?? 0,
                authors: f.cov_authors ?? 0,
                authorsUnrecorded: f.cov_authors_unrecorded ?? 0,
              },
      })),
    ),
    developers: await Promise.all(
      developerRows.map(async (u) => ({
        anonId: await anon("user", u.id),
        role: u.role,
        aiToolExperience: u.ai_tool_experience,
        stackFamiliarity: u.stack_familiarity,
        engineerYears: u.engineer_years,
        aiBilling: u.ai_billing,
        surveyAnsweredAt: u.answered_at,
        surveyAnswers: u.answers,
        promptTextEnabled: u.prompt_text_enabled === null ? null : u.prompt_text_enabled === 1,
        consentTermsVersion: u.terms_version,
        consentAt: u.accepted_at,
      })),
    ),
    projects: await Promise.all(
      projectRows.map(async (p) => ({
        anonId: await anon("project", p.id),
        defaultBranch: p.default_branch,
        repoCreatedAt: p.repo_created_at,
        primaryLanguage: p.primary_language,
        measureStartedAt: p.measure_started_at,
        firstWbsAt: p.first_wbs_at,
        sessions: p.sessions,
        frameworks: p.frameworks === null ? [] : p.frameworks.split("|").sort(),
        aiCostMicro: p.ai_cost,
        // 機能への割り当ては割合を丸めているので、わずかに負になることがある
        unlistedCostMicro: Math.max(0, p.ai_cost - p.feature_cost),
      })),
    ),
    wbsVersions: await withProjectAnon(wbsVersions),
    wbsChecks: await withProjectAnon(
      await all<Record<string, unknown>>(
        env.DB,
        `SELECT c.checked_at, p.full_name AS project, p.id AS project_id, c.head_sha, c.outcome, c.files_changed, c.doc_changes, c.new_doc_candidates, c.new_docs, c.wbs_version_id
           FROM wbs_update_checks c JOIN projects p ON p.id = c.project_id ORDER BY c.checked_at DESC LIMIT 200`,
      ),
    ),
    forecasts: await withProjectAnon(forecasts),
    aiUsage,
  };
}

interface FeatureDbRow {
  cov_commits: number | null;
  cov_unrecorded: number | null;
  cov_unrecorded_ai: number | null;
  cov_unknown: number | null;
  cov_authors: number | null;
  cov_authors_unrecorded: number | null;
  project_id: string;
  id: string;
  project: string;
  ordinal: number;
  name_enc: string;
  description_enc: string | null;
  domain: string | null;
  started_at_estimate: number;
  fp_ei: number | null;
  fp_eo: number | null;
  fp_eq: number | null;
  fp_ilf: number | null;
  fp_eif: number | null;
  fp_complexity: string | null;
  story_points: number | null;
  bottomup_minutes: number | null;
  bottomup_tokens_in: number | null;
  bottomup_tokens_out: number | null;
  user_state: string | null;
  auto_done_at: string | null;
  completed_at: string | null;
  finalized_at: string | null;
  removed_at: string | null;
  research_excluded_at: string | null;
  research_excluded_reason: string | null;
  a_id: string | null;
  sessions: number | null;
  active_seconds: number | null;
  tokens_in: number | null;
  tokens_out: number | null;
  cost_micro: number | null;
  base_tokens_in: number | null;
  base_tokens_out: number | null;
  base_known: number | null;
  main_model: string | null;
  first_activity_at: string | null;
  last_activity_at: string | null;
  turns: number | null;
  turns_new: number | null;
  turns_human_fix: number | null;
  turns_spec_change: number | null;
  turn_tokens_mean: number | null;
  turn_tokens_median: number | null;
  turn_tokens_sd: number | null;
  turn_requests_mean: number | null;
  supervise_count: number | null;
  supervise_seconds: number | null;
  supervise_median: number | null;
  supervise_sd: number | null;
  ai_seconds: number | null;
  ai_permission_wait_seconds: number | null;
  ai_turns_estimated: number | null;
  ai_turns_unknown: number | null;
  files_changed: number | null;
  thinking_tokens: number | null;
  compactions: number | null;
  auto_compactions: number | null;
  lines_added: number | null;
  lines_deleted: number | null;
  lang_lines: string | null;
}

/** lang_lines の JSON を読む（壊れていれば空） */
function parseLangLines(v: string | null): { language: string; additions: number; deletions: number }[] {
  if (v === null) return [];
  try {
    const arr = JSON.parse(v) as unknown;
    return Array.isArray(arr)
      ? arr.flatMap((x) =>
          typeof x === "object" && x !== null && typeof (x as { language?: unknown }).language === "string"
            ? [{ language: String((x as { language: string }).language), additions: Number((x as { additions?: unknown }).additions) || 0, deletions: Number((x as { deletions?: unknown }).deletions) || 0 }]
            : [],
        )
      : [];
  } catch {
    return [];
  }
}

/**
 * 研究用の匿名ID。運営者の鍵による HMAC の先頭16文字（同じ人・同じプロジェクトはいつも同じID。鍵がなければ元に戻せない）
 */
export function anonymizer(key: string): (kind: "user" | "project", id: string) => Promise<string> {
  const cache = new Map<string, string>();
  return async (kind, id) => {
    const k = `${kind}:${id}`;
    const hit = cache.get(k);
    if (hit !== undefined) return hit;
    const v = `${kind === "user" ? "u" : "p"}_${(await hmacSha256Hex(key, `atoikura-research:${k}`)).slice(0, 16)}`;
    cache.set(k, v);
    return v;
  };
}

/** 状態の履歴から、着手・完了・戻った回数を出す */
export function featureHistory(rows: readonly { state: string; source: string; at: string }[]): FeatureHistory | null {
  if (rows.length === 0) return null;
  const done = rows.filter((r) => r.state === "done");
  let reopenCount = 0;
  let confirmedByUser = false;
  rows.forEach((r, i) => {
    const prev = rows[i - 1];
    if (prev?.state === "done" && (r.state === "doing" || r.state === "candidate")) reopenCount += 1;
    if (prev?.state === "candidate" && r.state === "done" && r.source === "user") confirmedByUser = true;
  });
  return {
    startedAt: rows.find((r) => r.state !== "todo")?.at ?? null,
    completions: done.length,
    firstDoneAt: done[0]?.at ?? null,
    lastDoneAt: done.at(-1)?.at ?? null,
    lastDoneSource: done.at(-1)?.source ?? null,
    reopenCount,
    wasCandidate: rows.some((r) => r.state === "candidate"),
    confirmedByUser,
  };
}

/**
 * 書き出し用（JSON・CSV）。リポジトリ名を匿名のプロジェクトIDに置き換える（運営者の画面はリポジトリ名のまま）
 */
export function exportView(d: ResearchData): ResearchData {
  const swap = (rows: Record<string, unknown>[]) => rows.map(({ projectAnonId, project: _p, ...r }) => ({ project: projectAnonId, ...r }));
  return {
    ...d,
    features: d.features.map((f) => ({ ...f, project: f.projectAnonId })),
    wbsVersions: swap(d.wbsVersions),
    wbsChecks: swap(d.wbsChecks),
    forecasts: swap(d.forecasts),
    projectSizes: d.projectSizes.map((s) => ({ ...s, project: s.projectAnonId })),
  };
}

interface SizeDbRow {
  feature_id: string;
  recorded_at: string;
  source: string;
  fp_ei: number | null;
  fp_eo: number | null;
  fp_eq: number | null;
  fp_ilf: number | null;
  fp_eif: number | null;
  fp_complexity: string | null;
  fp: number | null;
  story_points: number | null;
}

function toSize(r: SizeDbRow): FeatureSize {
  const source = r.source === "estimated" || r.source === "recovered" ? r.source : "lost";
  return {
    recordedAt: r.recorded_at,
    source,
    fp: r.fp,
    storyPoints: r.story_points,
    fpDetail:
      r.fp_ei !== null && r.fp_eo !== null && r.fp_eq !== null && r.fp_ilf !== null && r.fp_eif !== null && r.fp_complexity !== null
        ? { ei: r.fp_ei, eo: r.fp_eo, eq: r.fp_eq, ilf: r.fp_ilf, eif: r.fp_eif, complexity: r.fp_complexity }
        : null,
  };
}

function toFeature(f: FeatureDbRow, estimates: EstimateRow[], name: string | null, description: string | null, inputTotals: Map<string, InputMix>): Omit<ResearchFeature, "projectAnonId" | "developers" | "history" | "sizes" | "ifpug" | "recording" | "coverage"> {
  const c = f.fp_complexity;
  const fpDetail =
    f.fp_ei !== null && f.fp_eo !== null && f.fp_eq !== null && f.fp_ilf !== null && f.fp_eif !== null && (c === "low" || c === "average" || c === "high")
      ? { ei: f.fp_ei, eo: f.fp_eo, eq: f.fp_eq, ilf: f.fp_ilf, eif: f.fp_eif, complexity: c }
      : null;
  const latestBeforeStart: Partial<Record<string, EstimateRow>> = {};
  for (const e of estimates) {
    if (e.before_start !== 1) continue;
    // 着手のあとに出した見積もりは、検証に使わない
    if (f.first_activity_at !== null && e.estimated_at > f.first_activity_at) continue;
    const prev = latestBeforeStart[e.method];
    if (prev === undefined || e.estimated_at > prev.estimated_at) latestBeforeStart[e.method] = e;
  }
  return {
    id: f.id,
    project: f.project,
    ordinal: f.ordinal,
    name,
    description,
    domain: f.domain,
    startedAtEstimate: f.started_at_estimate === 1,
    fp: fpDetail === null ? null : unadjustedFp(fpDetail as Parameters<typeof unadjustedFp>[0]),
    complexity: fpDetail === null ? null : complexityClass(unadjustedFp(fpDetail as Parameters<typeof unadjustedFp>[0])),
    fpDetail,
    storyPoints: f.story_points,
    bottomupMinutes: f.bottomup_minutes,
    bottomupTokensIn: f.bottomup_tokens_in,
    bottomupTokensOut: f.bottomup_tokens_out,
    userState: f.user_state,
    autoDoneAt: f.auto_done_at,
    completedAt: f.completed_at,
    finalizedAt: f.finalized_at,
    removedAt: f.removed_at,
    researchExcludedAt: f.research_excluded_at,
    researchExcludedReason: f.research_excluded_reason,
    actual:
      f.a_id === null
        ? null
        : {
            sessions: f.sessions ?? 0,
            activeSeconds: f.active_seconds ?? 0,
            tokensIn: f.tokens_in ?? 0,
            tokensOut: f.tokens_out ?? 0,
            costMicro: f.cost_micro ?? 0,
            baseTokensIn: f.base_tokens_in ?? 0,
            baseTokensOut: f.base_tokens_out ?? 0,
            baseKnown: f.base_known === 1,
            mainModel: f.main_model,
            firstActivityAt: f.first_activity_at,
            lastActivityAt: f.last_activity_at,
            prompts: f.turns,
            promptsNew: f.turns_new,
            promptsHumanFix: f.turns_human_fix,
            promptsSpecChange: f.turns_spec_change,
            tokensPerPrompt:
              f.turn_tokens_mean === null ? null : { mean: f.turn_tokens_mean, median: f.turn_tokens_median ?? 0, sd: f.turn_tokens_sd ?? 0 },
            requestsPerPrompt: f.turn_requests_mean,
            supervise:
              f.supervise_count === null || f.supervise_count === 0
                ? null
                : { count: f.supervise_count, totalSeconds: f.supervise_seconds ?? 0, median: f.supervise_median ?? 0, sd: f.supervise_sd ?? 0 },
            ai:
              f.ai_seconds === null
                ? null
                : { seconds: f.ai_seconds, permissionWaitSeconds: f.ai_permission_wait_seconds ?? 0, estimatedTurns: f.ai_turns_estimated ?? 0, unknownTurns: f.ai_turns_unknown ?? 0 },
            filesChanged: f.files_changed,
            thinkingTokens: f.thinking_tokens,
            compactions: f.compactions,
            autoCompactions: f.auto_compactions,
            linesAdded: f.lines_added,
            linesDeleted: f.lines_deleted,
            langLines: parseLangLines(f.lang_lines),
          },
    latestBeforeStart,
    estimates,
    estCost: Object.fromEntries(
      Object.entries(latestBeforeStart).flatMap(([m, e]): [string, EstimatedCost][] => {
        if (e === undefined) return [];
        // トークンのない見積もり（プロンプト回数。実績の金額から出している）は、残した金額のまま
        if (e.est_tokens_in === null || e.est_tokens_out === null) return e.est_cost_micro === null ? [] : [[m, { micro: e.est_cost_micro, repriced: false }]];
        // トークンの見積もりは、見積もった日の単価で、入力をそのプロジェクトの実績のキャッシュの割合に分けて換算し直す
        // （残した金額は、古いものは入力を全部通常の単価で換算していたため）
        // 単価が分からなければ、残した金額を使う
        const model = e.pricing_model_id ?? f.main_model;
        const c = costOf(e.est_tokens_in, e.est_tokens_out, model, e.estimated_at, pickInputMix(inputTotals, f.project_id, model));
        if (c !== null) return [[m, { micro: c, repriced: e.pricing_model_id === null }]];
        return e.est_cost_micro === null ? [] : [[m, { micro: e.est_cost_micro, repriced: false }]];
      }),
    ),
  };
}

/** 機能の状態（研究用の表示。ユーザーの画面の判定とは別に、記録そのものから決める） */
export function featureStatus(f: ResearchFeature): "削除" | "除外" | "確定" | "完了" | "作業中" | "未着手" {
  if (f.removedAt !== null) return "削除";
  if (f.researchExcludedAt !== null) return "除外";
  if (f.finalizedAt !== null) return "確定";
  if (f.completedAt !== null || f.userState === "done" || (f.autoDoneAt !== null && f.userState !== "doing")) return "完了";
  if ((f.actual?.sessions ?? 0) > 0 || f.userState === "doing") return "作業中";
  return "未着手";
}

/** 完了・確定した機能（実際のコストが出そろったもの） */
export function isDone(f: ResearchFeature): boolean {
  const s = featureStatus(f);
  return s === "完了" || s === "確定";
}

export interface CostComparisonRow {
  method: string;
  /** 見積もりと実績の両方がある、完了・確定した機能の数 */
  n: number;
  estimatedMicro: number;
  actualMicro: number;
  /** 実際 ÷ 見積もり（見積もりが 0 なら null） */
  ratio: number | null;
}

/** WBS から出した見積もりの金額と、実際にかかったコストの比較（完了・確定した機能だけ。方法ごと） */
export function costComparison(features: ResearchFeature[], project?: string): CostComparisonRow[] {
  return ESTIMATE_METHODS.map((method) => {
    let n = 0;
    let est = 0;
    let act = 0;
    for (const f of features) {
      if (project !== undefined && f.project !== project) continue;
      const e = f.estCost[method];
      if (e === undefined || f.actual === null || !isDone(f)) continue;
      n++;
      est += e.micro;
      act += f.actual.costMicro;
    }
    return { method, n, estimatedMicro: est, actualMicro: act, ratio: est > 0 ? act / est : null };
  }).filter((r) => r.n > 0);
}

/** 相対誤差 |見積もり − 実績| ÷ 実績（実績がなければ null） */
/** 同じ値には順位の平均を付ける（1始まり） */
function ranks(v: number[]): number[] {
  const order = v.map((x, i) => [x, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(v.length).fill(0);
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]?.[0] === order[i]?.[0]) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) out[order[k]?.[1] ?? 0] = r;
    i = j + 1;
  }
  return out;
}

export interface Spearman {
  rho: number;
  n: number;
  /** 95% 信頼区間（Fisher の z 変換。標準誤差は √(1.06 ÷ (n − 3))。Fieller ら 1957）。10件未満は null */
  ci: [number, number] | null;
}

/**
 * スピアマンの順位相関（同順位は平均順位にして、順位どうしのピアソン相関を取る）。
 * 3件未満、またはどちらかが全部同じ値なら null
 */
export function spearman(xs: number[], ys: number[]): Spearman | null {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  const rx = ranks(xs.slice(0, n));
  const ry = ranks(ys.slice(0, n));
  const mean = (n + 1) / 2;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = (rx[i] ?? 0) - mean;
    const dy = (ry[i] ?? 0) - mean;
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  if (sxx === 0 || syy === 0) return null;
  const rho = sxy / Math.sqrt(sxx * syy);
  let ci: [number, number] | null = null;
  if (n >= 10 && Math.abs(rho) < 1) {
    const z = Math.atanh(rho);
    const se = Math.sqrt(1.06 / (n - 3));
    ci = [Math.tanh(z - 1.96 * se), Math.tanh(z + 1.96 * se)];
  }
  return { rho, n, ci };
}

export function mre(estimate: number, actual: number): number | null {
  return actual > 0 ? Math.abs(estimate - actual) / actual : null;
}

/** 表計算ソフトで式として動かないよう、先頭が = + - @ の値には ' を付ける */
function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * IFPUG の手順で数え直した FP（ADR 0035）：最初の値とその内訳・いつ・なぜ数えたか・着手前か、今の値、数え直した回数。
 * 着手前かは、最初の作業（実績の first_activity_at）より前に数えたか。作業がまだなければ着手前
 */
function ifpugCells(f: ResearchFeature): unknown[] {
  const s = f.ifpug[0];
  const last = f.ifpug.at(-1);
  if (s === undefined || last === undefined) return [null, null, null, null, null, null, null, null, null, null, null, 0, null, null];
  const firstWork = f.actual?.firstActivityAt ?? null;
  const beforeStart = firstWork === null || s.measuredAt <= firstWork ? 1 : 0;
  // 画面の数と作り込みの度合いは、出すようになった版（ADR 0036）の最新の値
  const withScreens = [...f.ifpug].reverse().find((x) => x.screens !== null);
  return [s.fp, s.ei, s.eo, s.eq, s.ilf, s.eif, s.measuredAt, s.trigger, s.methodVersion, beforeStart, last.fp, f.ifpug.length, withScreens?.screens ?? null, withScreens?.designLevel ?? null];
}

/** 最初に AI が出した規模（調整前 FP・SP と内訳）と、そのあと変わった回数 */
function firstSizeCells(sizes: FeatureSize[]): unknown[] {
  const s = sizes[0];
  if (s === undefined) return [null, null, null, null, null, null, null, null, null, null, null];
  const d = s.fpDetail;
  return [s.fp, s.storyPoints, s.source, s.recordedAt, d?.ei, d?.eo, d?.eq, d?.ilf, d?.eif, d?.complexity, sizes.length - 1];
}

/** 機能ごとに1行の CSV（検証に使う、着手前の最後の見積もりを横に並べる） */
export function featuresCsv(features: ResearchFeature[]): string {
  const head = [
    "feature_id", "project", "ordinal", "name", "description", "domain", "status", "started_at_estimate",
    "fp", "complexity_class", "complexity_rules_version", "fp_ei", "fp_eo", "fp_eq", "fp_ilf", "fp_eif", "fp_complexity", "story_points",
    "fp_first", "story_points_first", "size_first_source", "size_first_at", "fp_first_ei", "fp_first_eo", "fp_first_eq", "fp_first_ilf", "fp_first_eif", "fp_first_complexity", "size_revisions", "recording_status",
    "ifpug_fp_first", "ifpug_first_ei", "ifpug_first_eo", "ifpug_first_eq", "ifpug_first_ilf", "ifpug_first_eif", "ifpug_first_at", "ifpug_first_trigger", "ifpug_method_version", "ifpug_first_before_start",
    "ifpug_fp_latest", "ifpug_measurements", "ifpug_latest_screens", "ifpug_latest_design_level",
    "bottomup_minutes", "bottomup_tokens_in", "bottomup_tokens_out",
    ...ESTIMATE_METHODS.flatMap((m) => [`${m}_est_tokens_in`, `${m}_est_tokens_out`, `${m}_est_cost_micro`, `${m}_est_cost_repriced`, `${m}_rf`, `${m}_cf`, `${m}_estimated_at`]),
    "actual_sessions", "actual_active_seconds", "actual_tokens_in", "actual_tokens_out", "actual_cost_micro",
    "actual_base_tokens_in", "actual_base_tokens_out", "actual_base_known", "actual_main_model",
    "prompts", "prompts_new", "prompts_human_fix", "prompts_spec_change",
    "tokens_per_prompt_mean", "tokens_per_prompt_median", "tokens_per_prompt_sd", "requests_per_prompt_mean",
    "supervise_count", "supervise_seconds_total", "supervise_seconds_median", "supervise_seconds_sd",
    "ai_seconds", "ai_permission_wait_seconds", "ai_turns_estimated", "ai_turns_unknown",
    "files_changed", "thinking_tokens", "compactions", "auto_compactions",
    "lines_added", "lines_deleted", "lang_lines",
    "first_activity_at", "last_activity_at", "completed_at", "finalized_at", "removed_at", "research_excluded_at", "user_state",
    "developers", "state_started_at", "completions", "first_done_at", "last_done_at", "last_done_source", "reopen_count", "was_candidate", "confirmed_by_user",
    "commits", "commits_unrecorded", "commits_unrecorded_ai", "commits_unknown_author", "commit_authors", "commit_authors_unrecorded",
  ];
  const lines = [head.join(",")];
  for (const f of features) {
    const a = f.actual;
    const row: unknown[] = [
      f.id, f.project, f.ordinal, f.name, f.description, f.domain, featureStatus(f), f.startedAtEstimate ? 1 : 0,
      f.fp, f.complexity, f.complexity === null ? null : COMPLEXITY_RULES_VERSION, f.fpDetail?.ei, f.fpDetail?.eo, f.fpDetail?.eq, f.fpDetail?.ilf, f.fpDetail?.eif, f.fpDetail?.complexity, f.storyPoints,
      ...firstSizeCells(f.sizes),
      f.recording,
      ...ifpugCells(f),
      f.bottomupMinutes, f.bottomupTokensIn, f.bottomupTokensOut,
      ...ESTIMATE_METHODS.flatMap((m) => {
        const e = f.latestBeforeStart[m];
        return [e?.est_tokens_in, e?.est_tokens_out, f.estCost[m]?.micro, f.estCost[m] === undefined ? null : f.estCost[m]?.repriced ? 1 : 0, e?.rf, e?.cf, e?.estimated_at];
      }),
      a?.sessions, a?.activeSeconds, a?.tokensIn, a?.tokensOut, a?.costMicro,
      a?.baseTokensIn, a?.baseTokensOut, a === null ? null : a.baseKnown ? 1 : 0, a?.mainModel,
      a?.prompts, a?.promptsNew, a?.promptsHumanFix, a?.promptsSpecChange,
      a?.tokensPerPrompt?.mean, a?.tokensPerPrompt?.median, a?.tokensPerPrompt?.sd, a?.requestsPerPrompt,
      a?.supervise?.count, a?.supervise?.totalSeconds, a?.supervise?.median, a?.supervise?.sd,
      a?.ai?.seconds, a?.ai?.permissionWaitSeconds, a?.ai?.estimatedTurns, a?.ai?.unknownTurns,
      a?.filesChanged, a?.thinkingTokens, a?.compactions, a?.autoCompactions,
      a?.linesAdded, a?.linesDeleted, a === null || a.langLines.length === 0 ? null : a.langLines.map((l) => `${l.language}:+${l.additions}/-${l.deletions}`).join(" "),
      a?.firstActivityAt, a?.lastActivityAt, f.completedAt, f.finalizedAt, f.removedAt, f.researchExcludedAt, f.userState,
      f.developers.join(" "), f.history?.startedAt, f.history?.completions, f.history?.firstDoneAt, f.history?.lastDoneAt, f.history?.lastDoneSource,
      f.history?.reopenCount, f.history === null ? null : f.history.wasCandidate ? 1 : 0, f.history === null ? null : f.history.confirmedByUser ? 1 : 0,
      f.coverage?.commits, f.coverage?.commitsUnrecorded, f.coverage?.commitsUnrecordedAi, f.coverage?.commitsUnknownAuthor, f.coverage?.authors, f.coverage?.authorsUnrecorded,
    ];
    lines.push(row.map(csvCell).join(","));
  }
  return `﻿${lines.join("\r\n")}\r\n`;
}

export function classificationStats(
  rows: { project_id: string; kind: string; number: number; source: string; task_type: string | null; domain: string | null }[],
  filledByJev: number,
  agent: { task_type: string | null; agent_domain: string | null; wbs_domain: string | null }[],
): ClassificationStats {
  const byItem = new Map<string, { rule?: (typeof rows)[number]; jev?: (typeof rows)[number] }>();
  for (const r of rows) {
    const key = `${r.project_id}:${r.kind}:${r.number}`;
    const cur = byItem.get(key) ?? {};
    if (r.source === "rule") cur.rule = r;
    if (r.source === "jev") cur.jev = r;
    byItem.set(key, cur);
  }
  const fields = (["task_type", "domain"] as const).map((field) => {
    let ruleDecided = 0;
    let jevAnswered = 0;
    let bothDecided = 0;
    let agree = 0;
    for (const { rule, jev } of byItem.values()) {
      const rv = rule?.[field] ?? null;
      const jv = jev?.[field] ?? null;
      if (rv !== null) ruleDecided += 1;
      if (jv !== null) jevAnswered += 1;
      if (rv !== null && jv !== null) {
        bothDecided += 1;
        if (rv === jv) agree += 1;
      }
    }
    return { field, items: byItem.size, ruleDecided, jevAnswered, bothDecided, agree };
  });
  const compared = agent.filter((a) => a.agent_domain !== null && a.wbs_domain !== null);
  const types = new Map<string, number>();
  for (const a of agent) if (a.task_type !== null) types.set(a.task_type, (types.get(a.task_type) ?? 0) + 1);
  return {
    fields,
    filledByJev,
    agent: {
      reports: agent.length,
      domainCompared: compared.length,
      domainAgree: compared.filter((a) => a.agent_domain === a.wbs_domain).length,
      taskTypes: [...types.entries()].map(([taskType, n]) => ({ taskType, n })).sort((a, b) => b.n - a.n),
    },
  };
}
