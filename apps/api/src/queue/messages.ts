import type { GitHubEvent } from "../github/extract.ts";

/** キューに入れる仕事。タイトル・本文・秘密は入れない */
export type Job =
  /** 収集APIで受け取った送信データ。本体はセッションごとに R2 に置き、キーだけ渡す */
  | { type: "ingest"; userId: string; apiKeyId: string; r2Keys: string[]; receivedAt: string }
  /** Webhook から必要な値だけを取り出したもの */
  | { type: "github"; deliveryId: string; event: GitHubEvent }
  /** 既存の Issue・PR の取り込み（App を入れた直後） */
  | { type: "backfill"; projectId: string }
  /** ユーザーがアクセスできるリポジトリの確認と、未登録セッションの照合 */
  | { type: "sync_access"; userId: string }
  /** 1日1回の予測の記録（asOf は UTC の日付） */
  | { type: "forecast"; projectId: string; asOf: string }
  /** 要件定義書から WBS を作る（最初のセッションが届いたとき。ADR 0011・0012） */
  | { type: "wbs_build"; projectId: string; versionId: string }
  /** 要件定義書の差分を読む（最後の push から1時間後。pushedAt が最新でなければ何もしない） */
  | { type: "wbs_update"; projectId: string; pushedAt: string }
  /** 作業と機能の対応づけ（ADR 0012 §2）。コミットメッセージやタイトルは入れず、処理のときに GitHub から取る */
  | { type: "link_commits"; projectId: string; shas: string[] }
  | { type: "link_branch"; projectId: string; branch: string }
  | { type: "link_task"; projectId: string; kind: "issue" | "pr"; number: number }
  /** PR が閉じたときの、言語ごとの行数とコミットごとの記録（ADR 0010） */
  | { type: "pr_details"; projectId: string; number: number }
  /** 1日1回：γ を求め直し、まだ着手していない機能を見積もる（ADR 0011 §1.1） */
  | { type: "gamma" }
  /** 終了したプロジェクトの最終の規模を GitHub から測る（少しずつ。終わるまで積み直す。ADR 0029） */
  | { type: "measure_size"; projectId: string }
  /** マージされた PR にコストのコメントを付ける（リポジトリの設定でオンのときだけ。フェーズ4） */
  | { type: "pr_comment"; projectId: string; number: number }
  /** FP を IFPUG の手順で数え直す（ADR 0035） */
  | { type: "fp_measure"; measurementId: string };
