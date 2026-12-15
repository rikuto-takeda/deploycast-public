/**
 * GitHub Webhook のペイロードから、必要な値だけを取り出す。
 * タイトル・本文・コミットメッセージはここで特徴量や Issue 番号に変換し、以降には渡さない（ADR 0001）。
 * キュー・D1・R2 のどこにも、元のペイロードは残さない。
 */
import { coauthorTool } from "../domain/pr-details.ts";
import { classifyTaskType, issueRefsFromText } from "@deploycast/shared";

export interface RepoRef {
  githubRepoId: number;
  fullName: string;
  isPrivate: boolean;
  installationId: number;
}

export interface IssueFeatures {
  titleLength: number;
  bodyLength: number;
  hasCodeBlock: boolean;
  mentionedFiles: number;
  labelsAtOpen: string[];
}

export type GitHubEvent =
  | { type: "installation"; action: string; installationId: number; accountLogin: string; accountType: string; repos: Omit<RepoRef, "installationId">[] }
  | { type: "installation_repositories"; installationId: number; added: Omit<RepoRef, "installationId">[]; removedRepoIds: number[] }
  | { type: "repository"; action: string; repo: RepoRef }
  | {
      type: "issue";
      action: string;
      repo: RepoRef;
      number: number;
      githubIssueId: number;
      state: string;
      stateReason: string | null;
      labels: string[];
      milestoneNumber: number | null;
      authorGithubId: number | null;
      openedAt: string;
      closedAt: string | null;
      updatedAt: string;
      features: IssueFeatures;
      /** ラベルから決めた種別（タイトルは使わない） */
      taskType: string | null;
    }
  | {
      type: "pull_request";
      action: string;
      repo: RepoRef;
      number: number;
      githubPrId: number;
      state: string;
      merged: boolean;
      headRef: string | null;
      authorGithubId: number | null;
      closesIssues: number[];
      mentionsIssues: number[];
      labels: string[];
      /** ラベル → タイトルの Conventional Commits 接頭辞 の順で決めた種別。タイトル自体は捨てる */
      taskType: string | null;
      openedAt: string;
      mergedAt: string | null;
      closedAt: string | null;
      mergeCommitSha: string | null;
      additions: number | null;
      deletions: number | null;
      changedFiles: number | null;
      updatedAt: string;
    }
  | {
      type: "pull_request_review";
      action: string;
      repo: RepoRef;
      prNumber: number;
      reviewState: string;
      /** レビュー本文は取り出さない */
      reviewId: number | null;
      reviewerGithubId: number | null;
      submittedAt: string | null;
    }
  | {
      type: "push";
      repo: RepoRef;
      ref: string;
      /** 既定のブランチ（要件定義書の差分を見るのは、既定のブランチへの push だけ。ADR 0011 §1） */
      defaultBranch: string | null;
      /** push の後の HEAD */
      after: string | null;
      pushedAt: string;
      /** push した人（GitHub の数字の ID）と、そのログイン名（作成者の ID を引く手間を省くためだけに使い、保存しない） */
      senderGithubId: number | null;
      senderLogin: string | null;
      /**
       * authorLogin は、作成者の GitHub の ID を引くためだけに使い、保存しない（ADR 0021）。
       * coauthorTool：コミットメッセージの Co-Authored-By の AI ツール（メッセージは保存しない）
       */
      commits: {
        sha: string;
        closes: number[];
        mentions: number[];
        revertsSha: string | null;
        authorLogin: string | null;
        committedAt: string | null;
        coauthorTool: string | null;
      }[];
    }
  | {
      /** レビューのコメント（件数だけ数える。本文は取り出さない。ADR 0010 §2） */
      type: "pull_request_review_comment";
      action: string;
      repo: RepoRef;
      number: number;
    }
  | {
      /** CI のチェック（ADR 0010 §3）。チェック名は、保存する前にハッシュにする */
      type: "check_run";
      repo: RepoRef;
      checkRunId: number;
      name: string;
      headSha: string;
      status: string;
      conclusion: string | null;
      startedAt: string | null;
      completedAt: string | null;
      appId: number | null;
      /** フォークからの PR では空になる */
      prNumbers: number[];
    }
  | {
      type: "milestone";
      action: string;
      repo: RepoRef;
      number: number;
      state: string;
      dueOn: string | null;
      createdAt: string;
      closedAt: string | null;
    };

type J = Record<string, unknown>;

const o = (v: unknown): J => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as J) : {});
const s = (v: unknown): string | null => (typeof v === "string" ? v : null);
const n = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const labelNames = (v: unknown): string[] =>
  arr(v)
    .map((l) => s(o(l)["name"]))
    .filter((x): x is string => x !== null);

function repoOf(payload: J): RepoRef | null {
  const repo = o(payload["repository"]);
  const id = n(repo["id"]);
  const fullName = s(repo["full_name"]);
  const installationId = n(o(payload["installation"])["id"]);
  if (id === null || fullName === null || installationId === null) return null;
  return { githubRepoId: id, fullName: fullName.toLowerCase(), isPrivate: repo["private"] === true, installationId };
}

function bareRepo(r: unknown): Omit<RepoRef, "installationId"> | null {
  const repo = o(r);
  const id = n(repo["id"]);
  const fullName = s(repo["full_name"]);
  if (id === null || fullName === null) return null;
  return { githubRepoId: id, fullName: fullName.toLowerCase(), isPrivate: repo["private"] === true };
}

/** 本文の特徴量（§5.3）。本文そのものは返さない */
export function issueFeatures(title: string, body: string, labels: string[]): IssueFeatures {
  // 日本語の文中では直前に空白がないことが多いので、英数字・記号以外の文字を区切りとみなす
  const pathLike = body.match(/(?<![\w./-])(?:[\w.-]+\/)+[\w.-]+\.[A-Za-z0-9]{1,8}\b/g) ?? [];
  return {
    titleLength: [...title].length,
    bodyLength: [...body].length,
    hasCodeBlock: body.includes("```"),
    mentionedFiles: new Set(pathLike).size,
    labelsAtOpen: labels,
  };
}

export function extractEvent(eventName: string, payloadUnknown: unknown): GitHubEvent | null {
  const payload = o(payloadUnknown);
  const action = s(payload["action"]) ?? "";

  switch (eventName) {
    case "installation": {
      const inst = o(payload["installation"]);
      const id = n(inst["id"]);
      const account = o(inst["account"]);
      if (id === null) return null;
      return {
        type: "installation",
        action,
        installationId: id,
        accountLogin: s(account["login"]) ?? "",
        accountType: s(account["type"]) ?? "",
        repos: arr(payload["repositories"]).map(bareRepo).filter((r) => r !== null),
      };
    }
    case "installation_repositories": {
      const id = n(o(payload["installation"])["id"]);
      if (id === null) return null;
      return {
        type: "installation_repositories",
        installationId: id,
        added: arr(payload["repositories_added"]).map(bareRepo).filter((r) => r !== null),
        removedRepoIds: arr(payload["repositories_removed"])
          .map((r) => n(o(r)["id"]))
          .filter((x) => x !== null),
      };
    }
    case "repository": {
      const repo = repoOf(payload);
      return repo === null ? null : { type: "repository", action, repo };
    }
    case "issues": {
      const repo = repoOf(payload);
      const issue = o(payload["issue"]);
      const number = n(issue["number"]);
      const id = n(issue["id"]);
      const openedAt = s(issue["created_at"]);
      if (repo === null || number === null || id === null || openedAt === null) return null;
      const labels = labelNames(issue["labels"]);
      return {
        type: "issue",
        action,
        repo,
        number,
        githubIssueId: id,
        state: s(issue["state"]) ?? "open",
        stateReason: s(issue["state_reason"]),
        labels,
        milestoneNumber: n(o(issue["milestone"])["number"]),
        authorGithubId: n(o(issue["user"])["id"]),
        openedAt,
        closedAt: s(issue["closed_at"]),
        updatedAt: s(issue["updated_at"]) ?? openedAt,
        features: issueFeatures(s(issue["title"]) ?? "", s(issue["body"]) ?? "", labels),
        taskType: classifyTaskType({ labels }),
      };
    }
    case "pull_request": {
      const repo = repoOf(payload);
      const pr = o(payload["pull_request"]);
      const number = n(pr["number"]);
      const id = n(pr["id"]);
      const openedAt = s(pr["created_at"]);
      if (repo === null || number === null || id === null || openedAt === null) return null;
      const labels = labelNames(pr["labels"]);
      const refs = issueRefsFromText(s(pr["body"]) ?? "");
      return {
        type: "pull_request",
        action,
        repo,
        number,
        githubPrId: id,
        state: s(pr["state"]) ?? "open",
        merged: pr["merged"] === true || s(pr["merged_at"]) !== null,
        headRef: s(o(pr["head"])["ref"]),
        authorGithubId: n(o(pr["user"])["id"]),
        closesIssues: refs.closes,
        mentionsIssues: refs.mentions,
        labels,
        taskType: classifyTaskType({ labels, title: s(pr["title"]) ?? "" }),
        openedAt,
        mergedAt: s(pr["merged_at"]),
        closedAt: s(pr["closed_at"]),
        mergeCommitSha: s(pr["merge_commit_sha"]),
        additions: n(pr["additions"]),
        deletions: n(pr["deletions"]),
        changedFiles: n(pr["changed_files"]),
        updatedAt: s(pr["updated_at"]) ?? openedAt,
      };
    }
    case "pull_request_review": {
      const repo = repoOf(payload);
      const prNumber = n(o(payload["pull_request"])["number"]);
      if (repo === null || prNumber === null) return null;
      const review = o(payload["review"]);
      return {
        type: "pull_request_review",
        action,
        repo,
        prNumber,
        reviewState: (s(review["state"]) ?? "").toLowerCase(),
        reviewId: n(review["id"]),
        reviewerGithubId: n(o(review["user"])["id"]),
        submittedAt: s(review["submitted_at"]),
      };
    }
    case "pull_request_review_comment": {
      const repo = repoOf(payload);
      const number = n(o(payload["pull_request"])["number"]);
      if (repo === null || number === null) return null;
      return { type: "pull_request_review_comment", action, repo, number };
    }
    case "check_run": {
      const repo = repoOf(payload);
      const run = o(payload["check_run"]);
      const id = n(run["id"]);
      const headSha = s(run["head_sha"]);
      if (repo === null || id === null || headSha === null) return null;
      return {
        type: "check_run",
        repo,
        checkRunId: id,
        name: s(run["name"]) ?? "",
        headSha,
        status: s(run["status"]) ?? "",
        conclusion: s(run["conclusion"]),
        startedAt: s(run["started_at"]),
        completedAt: s(run["completed_at"]),
        appId: n(o(run["app"])["id"]),
        prNumbers: arr(run["pull_requests"])
          .map((pr) => n(o(pr)["number"]))
          .filter((x) => x !== null),
      };
    }
    case "push": {
      const repo = repoOf(payload);
      const ref = s(payload["ref"]);
      if (repo === null || ref === null) return null;
      return {
        type: "push",
        repo,
        ref,
        defaultBranch: s(o(payload["repository"])["default_branch"]),
        after: s(payload["after"]),
        pushedAt: new Date().toISOString(),
        senderGithubId: n(o(payload["sender"])["id"]),
        senderLogin: s(o(payload["sender"])["login"]),
        // キューの1メッセージの上限（128KB）に収めるため、最大500件にする
        commits: arr(payload["commits"])
          .slice(0, 500)
          .map((c) => {
            const sha = s(o(c)["id"]);
            if (sha === null) return null;
            const message = s(o(c)["message"]) ?? "";
            const refs = issueRefsFromText(message);
            return {
              sha,
              closes: refs.closes,
              mentions: refs.mentions,
              revertsSha: /This reverts commit ([0-9a-f]{7,40})/.exec(message)?.[1] ?? null,
              authorLogin: s(o(o(c)["author"])["username"]),
              committedAt: s(o(c)["timestamp"]),
              coauthorTool: coauthorTool(message),
            };
          })
          .filter((c) => c !== null),
      };
    }
    case "milestone": {
      const repo = repoOf(payload);
      const m = o(payload["milestone"]);
      const number = n(m["number"]);
      const createdAt = s(m["created_at"]);
      if (repo === null || number === null || createdAt === null) return null;
      return {
        type: "milestone",
        action,
        repo,
        number,
        state: s(m["state"]) ?? "open",
        dueOn: s(m["due_on"]),
        createdAt,
        closedAt: s(m["closed_at"]),
      };
    }
    default:
      return null;
  }
}
