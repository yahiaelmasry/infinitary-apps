import { cutText } from "@shared/textCut";
import {
  ForgeWriteError,
  isSignInForgeFailure,
  OpenPullRequestLimitError,
  type OpenPullRequestSummary,
} from "../../forge";

type RepoRead = {
  permissions?: { push?: boolean };
};

type RefRead = {
  object?: { sha?: unknown };
};

type SearchIssuesAnswer = {
  total_count?: number;
  incomplete_results?: boolean;
  items?: {
    number?: number;
    title?: string;
    html_url?: string;
    draft?: boolean;
  }[];
};

type RepoIssueItem = {
  number?: number;
  title?: string;
  html_url?: string;
  draft?: boolean;
  pull_request?: unknown;
};

type OpenPullsReading = {
  pulls: OpenPullRequestSummary[];
  totalCount?: number;
  incomplete: boolean;
};

export type OpenPullRefusalInput = {
  place: string;
  repository: string;
  repoPath: string;
  source?: { fullName: string; path: string };
  branch: string;
  base: string;
  status: number;
  body: string;
  read: (path: string) => Promise<unknown>;
  viewerLogin: () => Promise<string>;
};

const EXPLICIT_REFUSAL_RE =
  /\bopen pull request limit\b|\bpull request (?:creation )?(?:limit|cap)\b/i;

/** Pull out structured `message` and `errors[].message` lines from a GitHub REST error body. */
export function githubErrorMessages(body: string): string[] {
  const messages: string[] = [];
  try {
    const answer: unknown = JSON.parse(body);
    if (answer && typeof answer === "object") {
      if ("message" in answer && typeof answer.message === "string") messages.push(answer.message);
      if ("errors" in answer && Array.isArray(answer.errors)) {
        for (const error of answer.errors) {
          if (error && typeof error.message === "string") messages.push(error.message);
        }
      }
    }
  } catch {
    // Non-JSON bodies carry no structured message to classify.
  }
  return messages;
}

/**
 * POST /pulls already returned a definite 403, 404 or 422 refusal before
 * diagnostic reads ran, so a 401 from any diagnostic read must stay a failed
 * `ForgeWriteError` rather than a bare `ForgeError` that turns saved-story
 * publication uncertain.
 */
function rethrowIfSignIn(caught: unknown): void {
  if (!isSignInForgeFailure(caught)) return;
  throw new ForgeWriteError(
    "failed",
    "sign-in",
    caught instanceof Error ? caught.message : String(caught),
  );
}

function cleanTitle(raw: string | undefined): string {
  const collapsed = (raw ?? "").replace(/\s+/g, " ").trim();
  return collapsed ? cutText(collapsed, 120) : "";
}

function isExactRef(value: unknown): boolean {
  // GitHub returns an array of matching refs with HTTP 200 when a branch name
  // does not exist itself but is a prefix of other branches.
  return (
    !Array.isArray(value) &&
    value !== null &&
    typeof value === "object" &&
    typeof (value as RefRead).object?.sha === "string"
  );
}

function formatPull(pull: OpenPullRequestSummary): string {
  const parts = [`#${pull.number}`];
  if (pull.title) parts.push(`"${pull.title}"`);
  if (pull.url) parts.push(`(${pull.url})`);
  return parts.join(" ");
}

function sortByNumber(pulls: OpenPullRequestSummary[]): OpenPullRequestSummary[] {
  return [...pulls].sort((a, b) => a.number - b.number);
}

async function readAuthorOpenPulls(
  input: Pick<OpenPullRefusalInput, "repository" | "repoPath" | "read">,
  author: string,
): Promise<OpenPullsReading | undefined> {
  const query = encodeURIComponent(`repo:${input.repository} is:pr is:open author:${author}`);
  try {
    const found = (await input.read(
      `/search/issues?q=${query}&per_page=100`,
    )) as SearchIssuesAnswer | null;
    if (found && Array.isArray(found.items)) {
      const pulls = sortByNumber(
        found.items.flatMap((item) =>
          typeof item?.number === "number"
            ? [
                {
                  number: item.number,
                  title: cleanTitle(item.title),
                  url: typeof item.html_url === "string" ? item.html_url : "",
                  draft: item.draft === true,
                },
              ]
            : [],
        ),
      );
      if (pulls.length > 0) {
        const totalCount = typeof found.total_count === "number" ? found.total_count : pulls.length;
        return {
          pulls,
          totalCount,
          incomplete: found.incomplete_results === true || totalCount > pulls.length,
        };
      }
    }
  } catch (caught) {
    rethrowIfSignIn(caught);
  }
  // Fall back to the repository issues endpoint when search is rate-limited or
  // has not indexed a newly opened pull request yet.
  try {
    const listed = (await input.read(
      `${input.repoPath}/issues?state=open&creator=${encodeURIComponent(author)}&per_page=100`,
    )) as RepoIssueItem[] | null;
    if (!Array.isArray(listed)) return undefined;
    const pulls = sortByNumber(
      listed.flatMap((item) =>
        item && item.pull_request !== undefined && typeof item.number === "number"
          ? [
              {
                number: item.number,
                title: cleanTitle(item.title),
                url: typeof item.html_url === "string" ? item.html_url : "",
                draft: item.draft === true,
              },
            ]
          : [],
      ),
    );
    return {
      pulls,
      incomplete: listed.length >= 100,
    };
  } catch (caught) {
    rethrowIfSignIn(caught);
    return undefined;
  }
}

function listOpenPullsSentence(
  repository: string,
  author: string | undefined,
  reading: OpenPullsReading,
): string {
  const ready = reading.pulls.filter((pull) => !pull.draft);
  const drafts = reading.pulls.filter((pull) => pull.draft);
  const by = author ? ` by ${author}` : "";
  // i18n-exempt: served to the crewmate in open_change's refusal, never shown to a person
  const more =
    reading.incomplete &&
    reading.totalCount !== undefined &&
    reading.totalCount > reading.pulls.length
      ? ` (${reading.totalCount} total open; showing ${reading.pulls.length}.)`
      : reading.incomplete
        ? " More open pull requests may not be listed."
        : "";
  if (ready.length > 0 && drafts.length > 0) {
    // i18n-exempt: served to the crewmate in open_change's refusal, never shown to a person
    return `Open pull requests${by} on ${repository} (${ready.length} ready): ${ready.map(formatPull).join("; ")}. Also open as drafts (${drafts.length}, which repositories may exclude from the limit): ${drafts.map(formatPull).join("; ")}.${more}`;
  }
  if (ready.length > 0) {
    // i18n-exempt: served to the crewmate in open_change's refusal, never shown to a person
    return `Open pull requests${by} on ${repository} (${ready.length}): ${ready.map(formatPull).join("; ")}.${more}`;
  }
  if (drafts.length > 0) {
    // i18n-exempt: served to the crewmate in open_change's refusal, never shown to a person
    return `Open draft pull requests${by} on ${repository} (${drafts.length}, which a repository's limit may count): ${drafts.map(formatPull).join("; ")}.${more}`;
  }
  return "";
}

/**
 * GitHub answers HTTP 404 (`Not Found`) on `POST /repos/{owner}/{repo}/pulls`
 * when a contributor without write access has reached the repository's open
 * pull request limit, and exposes the limit setting only to repository admins.
 * Confirm the upstream repository is pull-only, both branches exist on GitHub,
 * and the contributor already has open pull requests there before attributing
 * the 404 to that limit; also recognize an explicit limit refusal on 403/404/422.
 */
export async function detectOpenPullRequestLimit(
  input: OpenPullRefusalInput,
): Promise<OpenPullRequestLimitError | undefined> {
  const messages = githubErrorMessages(input.body);
  const explicit =
    [403, 404, 422].includes(input.status) &&
    messages.some((text) => EXPLICIT_REFUSAL_RE.test(text));
  const source = input.source;
  if (!explicit && !(input.status === 404 && source)) return undefined;

  if (!explicit) {
    if (!source) return undefined;
    try {
      const repo = (await input.read(input.repoPath)) as RepoRead | null;
      if (repo?.permissions?.push !== false) return undefined;
      const forkRef = await input.read(
        `${source.path}/git/ref/heads/${encodeURIComponent(input.branch)}`,
      );
      if (!isExactRef(forkRef)) return undefined;
      const baseRef = await input.read(
        `${input.repoPath}/git/ref/heads/${encodeURIComponent(input.base)}`,
      );
      if (!isExactRef(baseRef)) return undefined;
    } catch (caught) {
      rethrowIfSignIn(caught);
      return undefined;
    }
  }

  let author = "";
  try {
    author = (await input.viewerLogin()).trim();
  } catch (caught) {
    rethrowIfSignIn(caught);
    if (!explicit) return undefined;
  }

  const reading = author ? await readAuthorOpenPulls(input, author) : undefined;
  if (!explicit && (!reading || reading.pulls.length === 0)) return undefined;

  const openPullRequests = reading?.pulls ?? [];
  // i18n-exempt: served to the crewmate in open_change's refusal, never shown to a person
  const lead = explicit
    ? `${input.place} refused to open the pull request on ${input.repository} (${input.status}): ${messages.join(" ")}. Nothing was written.`
    : `${input.place} refused to open the pull request on ${input.repository} (404). Nothing was written. Both ${source?.fullName ?? input.repository}:${input.branch} and ${input.base} exist, and ${author} has no write access to ${input.repository}: ${input.place} answers 404 here when an account without write access has reached the repository's open pull request limit (which its API does not expose).`;
  const listed = reading
    ? listOpenPullsSentence(input.repository, author || undefined, reading)
    : "";
  const message = listed ? `${lead} ${listed}` : lead;

  return new OpenPullRequestLimitError(message, {
    repository: input.repository,
    ...(author ? { author } : {}),
    openPullRequests,
    ...(reading?.totalCount !== undefined ? { totalCount: reading.totalCount } : {}),
    ...(reading?.incomplete ? { incomplete: true } : {}),
    confirmed: explicit,
  });
}
