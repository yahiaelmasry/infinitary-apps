import { describe, expect, it } from "vitest";
import { ForgeWriteError, OpenPullRequestLimitError } from "../../forge";
import { GitHubForge } from "./githubForge";

/** Approved change D: host fork facts and source identity determine where a contribution opens. */
const upstream = {
  id: 1296269,
  full_name: "octocat/Hello-World",
  clone_url: "https://github.com/octocat/Hello-World.git",
  owner: { id: 1 },
  permissions: { push: false },
  default_branch: "main",
  visibility: "public",
  private: false,
};
const fork = {
  ...upstream,
  id: 210,
  full_name: "contributor/renamed-fork",
  clone_url: "https://github.com/contributor/renamed-fork.git",
  owner: { id: 2 },
  permissions: { push: true },
  fork: true,
  parent: upstream,
  source: { id: upstream.id },
};
const head = "5a0874c2a566e422e3373b42c7e2c994cd3a5ab1";

function fixture(
  source = false,
  token: () => Promise<string | undefined> = async () => "disposable-test-sign-in",
) {
  const calls: { path: string; method: string; body?: Record<string, unknown> }[] = [];
  const response = new Map<string, unknown>([
    ["/user", { id: fork.owner.id, login: "contributor" }],
    ["/repos/octocat/Hello-World", upstream],
    ["/repos/contributor/renamed-fork", fork],
    ["/repos/contributor/Hello-World", null],
    ["/user/repos?affiliation=owner&per_page=100&page=1", [fork]],
  ]);
  const forge = new GitHubForge(
    {
      kind: "github",
      host: "github.com",
      owner: "octocat",
      name: "Hello-World",
      dir: "",
      ...(source ? { source: { id: fork.id, fullName: fork.full_name } } : {}),
    },
    {
      token,
      fetch: async (input, init) => {
        const path = new URL(String(input)).pathname + new URL(String(input)).search;
        const method = init?.method ?? "GET";
        const body = init?.body
          ? (JSON.parse(String(init.body)) as Record<string, unknown>)
          : undefined;
        calls.push({ path, method, ...(body ? { body } : {}) });
        const value = response.get(`${method} ${path}`) ?? response.get(path);
        if (value instanceof Response) return value.clone();
        if (value instanceof Error) throw value;
        if (value === undefined) throw new Error(`Unexpected host request: ${method} ${path}`);
        return new Response(JSON.stringify(value), {
          status: value === null ? 404 : method === "POST" ? 201 : 200,
        });
      },
    },
  );
  return { forge, calls, response };
}

describe("approved fork contribution route on GitHub", () => {
  // Regression: normal fork discovery takes one direct repository read, not a scan of every owned fork.
  it("checks the normal fork address before enumerating renamed forks", async () => {
    const { forge, response, calls } = fixture();
    response.set("/repos/contributor/Hello-World", {
      ...fork,
      full_name: "contributor/Hello-World",
      clone_url: "https://github.com/contributor/Hello-World.git",
    });
    expect(await forge.contributions.findFork()).toMatchObject({
      fullName: "contributor/Hello-World",
    });
    expect(calls.some((call) => call.path.startsWith("/user/repos"))).toBe(false);
  });

  // Regression: only an explicit host refusal may allow another fork-creation request.
  it.each([
    { status: 403, outcome: "failed" },
    { status: 502, outcome: "uncertain" },
  ])("classifies a $status fork-creation answer as $outcome", async ({ status, outcome }) => {
    const { forge, response } = fixture();
    response.set(
      "POST /repos/octocat/Hello-World/forks",
      new Response(
        JSON.stringify({
          message: status === 403 ? "Resource not accessible by integration" : "Bad gateway",
        }),
        { status },
      ),
    );
    await expect(forge.contributions.createFork()).rejects.toMatchObject({ outcome });
  });

  it("classifies an unreadable sign-in before transmission as a definite failed attempt", async () => {
    const { forge, calls } = fixture(false, async () => {
      throw new Error("The saved sign-in is unavailable");
    });
    await expect(forge.contributions.createFork()).rejects.toMatchObject({
      outcome: "failed",
      failure: "transient",
    });
    expect(calls).toHaveLength(0);
  });

  it("retains an uncertain outcome when the fork-creation connection fails", async () => {
    const { forge, response } = fixture();
    response.set(
      "POST /repos/octocat/Hello-World/forks",
      new Error("Connection closed after request transmission"),
    );
    await expect(forge.contributions.createFork()).rejects.toMatchObject({ outcome: "uncertain" });
  });

  it("reads an imported owned fork's parent and finds a renamed owned fork without creating another", async () => {
    const { forge, response, calls } = fixture();
    const facts = await forge.contributions.inspect();
    expect(facts).toMatchObject({ canPush: false, owned: false, project: { id: upstream.id } });
    expect(await forge.contributions.findFork()).toEqual({
      id: fork.id,
      fullName: fork.full_name,
      origin: fork.clone_url,
    });
    response.set("/repos/octocat/Hello-World", fork);
    expect(await forge.contributions.inspect()).toMatchObject({
      owned: true,
      parent: { id: upstream.id },
    });
    expect(calls.every((call) => call.method === "GET")).toBe(true);
  });

  it("opens upstream using the fork's owner and repository, reads its branch, and keeps pictures local", async () => {
    const { forge, response, calls } = fixture(true);
    const branch = "contribute/fix";
    response.set(`/repos/contributor/renamed-fork/git/ref/heads/${encodeURIComponent(branch)}`, {
      object: { type: "commit", sha: head },
    });
    response.set("POST /repos/octocat/Hello-World/pulls", {
      number: 12,
      html_url: "https://github.com/octocat/Hello-World/pull/12",
      title: "fix: correct the example",
      body: "Contribution story",
      head: { sha: head, ref: branch, repo: { full_name: fork.full_name } },
      base: { ref: upstream.default_branch },
    });
    expect(await forge.branchHead(branch)).toBe(head);
    const opened = await forge.openChange({
      branch,
      title: "fix: correct the example",
      body: "Contribution story",
    });
    expect(opened).toMatchObject({ number: 12, headSha: head, branch });
    expect(calls.find((call) => call.method === "POST")).toMatchObject({
      path: "/repos/octocat/Hello-World/pulls",
      body: {
        head: `contributor:${branch}`,
        head_repo: "renamed-fork",
        base: upstream.default_branch,
      },
    });
    expect(await forge.storyDestination()).toMatchObject({
      projectId: upstream.id,
      media: "card-only",
    });
  });

  it("does not confuse another fork's identically named branch with this contribution", async () => {
    const { forge, response } = fixture(true);
    const path = "/repos/octocat/Hello-World/pulls?head=contributor%3Afix&state=open&per_page=1";
    response.set(path, [
      {
        number: 1,
        head: { sha: head, ref: "fix", repo: { full_name: "contributor/different-project" } },
      },
    ]);
    expect(await forge.changeFor("fix")).toBeNull();
  });
  it("cannot merge through a source-bound provider", async () => {
    const { forge, calls } = fixture(true);
    const change = { branch: "contribute/fix", number: 12, url: null, headSha: head };
    await expect(forge.putIn(change, head, "squash")).rejects.toMatchObject({
      failure: "permission",
    });
    await expect(forge.putInSkippingRules(change, head)).rejects.toMatchObject({
      failure: "permission",
    });
    expect(calls).toEqual([]);
  });

  // Intent: when GitHub answers 404 at a repository's open PR limit for a pull-only contributor,
  // openChange names the open PRs (separating ready from drafts) instead of a bare 404.
  it("names open upstream pull requests when a fork contribution hits GitHub's 404 open PR limit", async () => {
    const { forge, response } = fixture(true);
    const branch = "contribute/fix";
    const searchPath = `/search/issues?q=${encodeURIComponent("repo:octocat/Hello-World is:pr is:open author:contributor")}&per_page=100`;
    response.set(
      "POST /repos/octocat/Hello-World/pulls",
      new Response(JSON.stringify({ message: "Not Found" }), { status: 404 }),
    );
    response.set(`/repos/contributor/renamed-fork/git/ref/heads/${encodeURIComponent(branch)}`, {
      object: { type: "commit", sha: head },
    });
    response.set("/repos/octocat/Hello-World/git/ref/heads/main", {
      object: { type: "commit", sha: "1111111111111111111111111111111111111111" },
    });
    response.set(searchPath, {
      total_count: 5,
      incomplete_results: false,
      items: [
        {
          number: 1352,
          title: "fix: third open PR",
          html_url: "https://github.com/octocat/Hello-World/pull/1352",
          draft: false,
        },
        {
          number: 438,
          title: "fix: first open PR",
          html_url: "https://github.com/octocat/Hello-World/pull/438",
          draft: false,
        },
        {
          number: 1300,
          title: "fix: second open PR",
          html_url: "https://github.com/octocat/Hello-World/pull/1300",
          draft: false,
        },
        {
          number: 1461,
          title: "feat: draft one",
          html_url: "https://github.com/octocat/Hello-World/pull/1461",
          draft: true,
        },
        {
          number: 1462,
          title: "feat: draft two",
          html_url: "https://github.com/octocat/Hello-World/pull/1462",
          draft: true,
        },
      ],
    });

    const caught = await forge
      .openChange({ branch, title: "feat: fourth PR", body: "Story" })
      .catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(OpenPullRequestLimitError);
    expect(caught).toBeInstanceOf(ForgeWriteError);
    const limit = caught as OpenPullRequestLimitError;
    expect(limit.outcome).toBe("failed");
    expect(limit.failure).toBe("refused");
    expect(limit.details.confirmed).toBe(false);
    expect(limit.details.repository).toBe("octocat/Hello-World");
    expect(limit.details.author).toBe("contributor");
    expect(limit.details.openPullRequests.map((item) => item.number)).toEqual([
      438, 1300, 1352, 1461, 1462,
    ]);
    expect(limit.message).toContain("open pull request limit");
    expect(limit.message).toContain(
      'Open pull requests by contributor on octocat/Hello-World (3 ready): #438 "fix: first open PR" (https://github.com/octocat/Hello-World/pull/438); #1300 "fix: second open PR" (https://github.com/octocat/Hello-World/pull/1300); #1352 "fix: third open PR" (https://github.com/octocat/Hello-World/pull/1352).',
    );
    expect(limit.message).toContain(
      'Also open as drafts (2, which repositories may exclude from the limit): #1461 "feat: draft one" (https://github.com/octocat/Hello-World/pull/1461); #1462 "feat: draft two" (https://github.com/octocat/Hello-World/pull/1462).',
    );
  });

  // Intent: when GitHub Search is rate-limited or lags behind a newly opened PR, fall back to the
  // repository issues endpoint filtered by creator so the open PRs are still named.
  it("falls back to repository issues when search is rate-limited on a 404 fork refusal", async () => {
    const { forge, response } = fixture(true);
    const branch = "contribute/fix";
    const searchPath = `/search/issues?q=${encodeURIComponent("repo:octocat/Hello-World is:pr is:open author:contributor")}&per_page=100`;
    response.set(
      "POST /repos/octocat/Hello-World/pulls",
      new Response(JSON.stringify({ message: "Not Found" }), { status: 404 }),
    );
    response.set(`/repos/contributor/renamed-fork/git/ref/heads/${encodeURIComponent(branch)}`, {
      object: { type: "commit", sha: head },
    });
    response.set("/repos/octocat/Hello-World/git/ref/heads/main", {
      object: { type: "commit", sha: "1111111111111111111111111111111111111111" },
    });
    response.set(
      searchPath,
      new Response(JSON.stringify({ message: "API rate limit exceeded" }), { status: 403 }),
    );
    response.set("/repos/octocat/Hello-World/issues?state=open&creator=contributor&per_page=100", [
      {
        number: 99,
        title: "A plain issue, not a PR",
        html_url: "https://github.com/octocat/Hello-World/issues/99",
      },
      {
        number: 120,
        title: "fix: open pull request",
        html_url: "https://github.com/octocat/Hello-World/pull/120",
        draft: false,
        pull_request: { url: "https://api.github.com/repos/octocat/Hello-World/pulls/120" },
      },
    ]);

    const caught = await forge
      .openChange({ branch, title: "feat: next", body: "Story" })
      .catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(OpenPullRequestLimitError);
    const limit = caught as OpenPullRequestLimitError;
    expect(limit.details.openPullRequests).toEqual([
      {
        number: 120,
        title: "fix: open pull request",
        url: "https://github.com/octocat/Hello-World/pull/120",
        draft: false,
      },
    ]);
    expect(limit.message).not.toContain("#99");
    expect(limit.message).toContain('#120 "fix: open pull request"');
  });

  // Intent: keep the ordinary 404 refusal whenever the branch is not pushed, the base branch is
  // missing, the sign-in has write access, or the contributor has no open PRs upstream.
  it.each([
    "unpushed-fork-branch",
    "prefix-match-array-fork-ref",
    "missing-base-branch",
    "has-push-access",
    "no-open-pulls",
  ] as const)("keeps the ordinary 404 refusal when %s", async (scenario) => {
    const { forge, response } = fixture(true);
    const branch = "contribute/fix";
    const searchPath = `/search/issues?q=${encodeURIComponent("repo:octocat/Hello-World is:pr is:open author:contributor")}&per_page=100`;
    response.set(
      "POST /repos/octocat/Hello-World/pulls",
      new Response(JSON.stringify({ message: "Not Found" }), { status: 404 }),
    );
    response.set("/repos/octocat/Hello-World", {
      ...upstream,
      permissions: { push: scenario === "has-push-access" },
    });
    response.set(
      `/repos/contributor/renamed-fork/git/ref/heads/${encodeURIComponent(branch)}`,
      scenario === "unpushed-fork-branch"
        ? null
        : scenario === "prefix-match-array-fork-ref"
          ? [{ ref: "refs/heads/contribute/fix-other", object: { sha: head } }]
          : { object: { type: "commit", sha: head } },
    );
    response.set(
      "/repos/octocat/Hello-World/git/ref/heads/main",
      scenario === "missing-base-branch"
        ? null
        : { object: { type: "commit", sha: "1111111111111111111111111111111111111111" } },
    );
    response.set(searchPath, {
      total_count: scenario === "no-open-pulls" ? 0 : 1,
      items:
        scenario === "no-open-pulls"
          ? []
          : [
              {
                number: 42,
                title: "Existing PR",
                html_url: "https://github.com/octocat/Hello-World/pull/42",
                draft: false,
              },
            ],
    });
    response.set(
      "/repos/octocat/Hello-World/issues?state=open&creator=contributor&per_page=100",
      [],
    );

    const caught = await forge
      .openChange({ branch, title: "feat: fix", body: "Story" })
      .catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(ForgeWriteError);
    expect(caught).not.toBeInstanceOf(OpenPullRequestLimitError);
    expect((caught as ForgeWriteError).message).toContain(
      "GitHub answered 404 when opening the pull request",
    );
  });

  // Intent: recognize an explicit GitHub open pull request limit message on 422/403 as well and
  // still name the contributor's open pull requests.
  it("recognizes an explicit pull request limit refusal on 422 and names the open pull requests", async () => {
    const { forge, response } = fixture(true);
    const branch = "contribute/fix";
    const searchPath = `/search/issues?q=${encodeURIComponent("repo:octocat/Hello-World is:pr is:open author:contributor")}&per_page=100`;
    response.set(
      "POST /repos/octocat/Hello-World/pulls",
      new Response(
        JSON.stringify({
          message: "Validation Failed",
          errors: [{ message: "You've reached the open pull request limit for this repository." }],
        }),
        { status: 422 },
      ),
    );
    response.set(searchPath, {
      total_count: 1,
      items: [
        {
          number: 77,
          title: "fix: open draft",
          html_url: "https://github.com/octocat/Hello-World/pull/77",
          draft: true,
        },
      ],
    });

    const caught = await forge
      .openChange({ branch, title: "feat: fix", body: "Story" })
      .catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(OpenPullRequestLimitError);
    const limit = caught as OpenPullRequestLimitError;
    expect(limit.details.confirmed).toBe(true);
    expect(limit.message).toContain(
      "You've reached the open pull request limit for this repository.",
    );
    expect(limit.message).toContain('#77 "fix: open draft"');
  });

  // Intent: if a diagnostic read during 404 inspection gets 401, propagate the sign-in failure as
  // a failed ForgeWriteError so re-authentication surfaces without marking publication uncertain.
  it("propagates a 401 sign-in failure during 404 limit inspection as a failed write error", async () => {
    const { forge, response } = fixture(true);
    const branch = "contribute/fix";
    response.set(
      "POST /repos/octocat/Hello-World/pulls",
      new Response(JSON.stringify({ message: "Not Found" }), { status: 404 }),
    );
    response.set(`/repos/contributor/renamed-fork/git/ref/heads/${encodeURIComponent(branch)}`, {
      object: { type: "commit", sha: head },
    });
    response.set("/repos/octocat/Hello-World/git/ref/heads/main", {
      object: { type: "commit", sha: "1111111111111111111111111111111111111111" },
    });
    response.set(
      "/user",
      new Response(JSON.stringify({ message: "Bad credentials" }), { status: 401 }),
    );

    const caught = await forge
      .openChange({ branch, title: "feat: fix", body: "Story", base: "main" })
      .catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(ForgeWriteError);
    expect((caught as ForgeWriteError).outcome).toBe("failed");
    expect((caught as ForgeWriteError).failure).toBe("sign-in");
  });
});
