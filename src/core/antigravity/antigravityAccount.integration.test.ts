import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ANTIGRAVITY_PROVIDER_ID, antigravityMissingText } from "@shared/antigravity";
import type { AuthNotice, AuthPromptView } from "@shared/providers";
import { describe, expect, it, vi } from "vitest";
import type { AgyCommandScenario } from "../../../tests/helpers/agyCommandStandIn";
import type { AgyScenario } from "../../../tests/helpers/agyStandIn";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { pickFrom, seededRandom } from "../../../tests/helpers/seededRandom";
import type { AuthInteractionBridge } from "../pi/piAuth";
import { ANTIGRAVITY_LOGIN_WORDS, AntigravityAuthBackend, signInLink } from "./antigravityAuth";
import { readUsageReport, STOP_GRACE_MS } from "./antigravityUsage";

/**
 * Intent: INF-3776's approved plan, its second pull request - "Sign-in
 * runs the program's own `agy acp --login`" and the allowance is "agy -p
 * /usage --output-format json --print-timeout 20s, run only when the person
 * opens Subscriptions or presses Recheck allowance ... with automatic
 * updates off" - under the captain's constraint that Infinitary never reads
 * the program's saved sign-in. The stand-in (`tests/helpers/agyCommandStandIn.ts`)
 * plays the program as a real child process; no Google sign-in is used.
 */

const STAND_IN = join(import.meta.dirname, "../../../tests/helpers/agyCommandStandIn.ts");
const ACCOUNT = {
  providerId: ANTIGRAVITY_PROVIDER_ID,
  accountId: "acct_agy",
  // The account's folder in the vault, which the program's sign-in never uses.
  dir: "/nonexistent/accounts/google-antigravity/acct_agy",
};

/** An account in a folder of its own, where the sign-in's check runs the program. */
function account() {
  return { ...ACCOUNT, dir: scratchDir("infinitary-agy-account-") };
}

/** A program that answers the check as one with no sign-in: `auth_required` at `session/new`. */
const SIGNED_OUT: AgyScenario = { auth: "required", turns: [] };

/** The program's own words around Google's link, read from a real `agy acp --login`. */
const LINK = "https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=agy";
const LOGIN_WORDS = `Open this link in a browser to log in with Google:\n\n  ${LINK}\n\nThen paste the authorization code, or the full URL of the page you land on, and press Enter:\n`;

function program(scenario: AgyCommandScenario) {
  const dir = scratchDir("infinitary-agy-command-");
  const scenarioPath = join(dir, "scenario.json");
  const logPath = join(dir, "agy-log.jsonl");
  writeFileSync(scenarioPath, JSON.stringify(scenario));
  writeFileSync(logPath, "");
  const launch = (args: string[]) => () => ({
    command: process.execPath,
    args: [STAND_IN, scenarioPath, logPath, ...args],
  });
  const program = () => ({ command: process.execPath, args: [STAND_IN, scenarioPath, logPath] });
  const log = () =>
    readFileSync(logPath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  return { launch, program, log };
}

function bridge(answer: string | Error = "") {
  const notices: AuthNotice[] = [];
  const prompts: AuthPromptView[] = [];
  const opened: string[] = [];
  const controller = new AbortController();
  const value: AuthInteractionBridge = {
    prompt: async (prompt) => {
      prompts.push(prompt);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    notify: (notice) => notices.push(notice),
    openExternal: async (url) => {
      opened.push(url);
    },
    signal: controller.signal,
  };
  return { value, notices, prompts, opened, stop: () => controller.abort() };
}

describe("signing in to Antigravity", () => {
  it("opens the link the program prints and hands the program the code Google's page shows", async () => {
    // The program's own words, read from a real `agy acp --login`, with its
    // link cut to the parts the sign-in reads.
    const link = LINK;
    const agy = program({
      acp: SIGNED_OUT,
      login: { stdout: LOGIN_WORDS, readCode: true, exit: 0 },
    });
    const backend = new AntigravityAuthBackend({ program: agy.program });
    const login = bridge("4/0Abc-code");

    const ref = account();
    await backend.login({ ...ref, type: "oauth", bridge: login.value });

    expect(login.opened).toEqual([link]);
    expect(login.notices).toContainEqual(expect.objectContaining({ kind: "auth_url", url: link }));
    expect(login.prompts.map((prompt) => prompt.kind)).toEqual(["manual_code"]);
    // The check met a signed-out program first, then the program's own
    // sign-in ran and took the code.
    expect(agy.log()).toEqual([
      expect.objectContaining({ args: ["acp", "--gemini-dir", join(ref.dir, "check")] }),
      expect.objectContaining({ started: expect.anything() }),
      expect.objectContaining({ method: "initialize" }),
      expect.objectContaining({ method: "session/new" }),
      expect.objectContaining({ args: ["acp", "--login"] }),
      { code: "4/0Abc-code" },
    ]);
    // Removing the account never signs the program out.
    expect(await backend.logout({ ...ACCOUNT })).toEqual({ login: "kept" });
  });

  it("says the sign-in did not finish when the program exits without signing in", async () => {
    const agy = program({ acp: SIGNED_OUT, login: { stderr: "login cancelled\n", exit: 1 } });
    const backend = new AntigravityAuthBackend({ program: agy.program });

    await expect(
      backend.login({ ...account(), type: "oauth", bridge: bridge().value }),
    ).rejects.toThrow(ANTIGRAVITY_LOGIN_WORDS.unfinished);
  });

  it("stops the program when the person stops the sign-in", async () => {
    const agy = program({
      acp: SIGNED_OUT,
      login: {
        stdout: "Open https://accounts.google.com/o/oauth2/auth?client_id=agy\n",
        hang: true,
      },
    });
    const backend = new AntigravityAuthBackend({ program: agy.program });
    const login = bridge();

    const signingIn = backend.login({ ...account(), type: "oauth", bridge: login.value });
    await vi.waitFor(() =>
      expect(login.notices.map((notice) => notice.kind)).toContain("auth_url"),
    );
    login.stop();

    await expect(signingIn).rejects.toThrow("The sign-in was stopped.");
    expect(agy.log()).toContainEqual({ stopped: true });
  });

  it("stops the program at once when the person leaves the code prompt", async () => {
    // Reviewer's finding: a left prompt kept the program waiting until the
    // sign-in's timeout, and its one login refused another try meanwhile.
    const agy = program({
      acp: SIGNED_OUT,
      login: {
        stdout:
          "Open this link in a browser to log in with Google:\n\n  https://accounts.google.com/o/oauth2/auth?client_id=agy\n\n",
        readCode: true,
        exit: 0,
      },
    });
    const backend = new AntigravityAuthBackend({ program: agy.program });

    await expect(
      backend.login({ ...account(), type: "oauth", bridge: bridge(new Error("cancelled")).value }),
    ).rejects.toThrow("The sign-in was stopped.");
    expect(agy.log()).toContainEqual({ stopped: true });
  });

  it("opens the link only once the program has printed it whole", () => {
    // Reviewer's finding: a link split across two reads opened cut short.
    const link = "https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=agy";
    expect(signInLink(`Open this link:\n\n  ${link.slice(0, 40)}`)).toBeUndefined();
    expect(signInLink(`Open this link:\n\n  ${link}\n`)).toBe(link);
  });

  it("offers no sign-in, and says why, on a computer without the program", async () => {
    const backend = new AntigravityAuthBackend({ program: () => undefined });

    expect(backend.authTypes(ANTIGRAVITY_PROVIDER_ID)).toEqual([]);
    expect(backend.unavailable()?.detail).toBe(antigravityMissingText());
    await expect(
      backend.login({ ...ACCOUNT, type: "oauth", bridge: bridge().value }),
    ).rejects.toThrow(antigravityMissingText());
    expect(await backend.health({ ...ACCOUNT })).toMatchObject({
      state: "degraded",
      detail: antigravityMissingText(),
    });
  });
});

/**
 * Intent: INF-8539's approved plan, the captain's answer A ("Use it at
 * once: no question; switch afterwards from the row"): before `agy acp
 * --login`, the sign-in asks the installed program whether it is signed in
 * already, and only an opened session skips Google's page. Each case plays
 * the program over its own protocol (`tests/helpers/agyStandIn.ts`) and
 * reads from the stand-in's log whether the program's own sign-in ran.
 */
describe("checking Antigravity's sign-in first", () => {
  const TIER = "Antigravity Starter Quota";
  const GEMINI = [{ id: "gemini-4-hydrogen-high", name: "Gemini 4 Hydrogen (High)" }];

  type Entry = Record<string, unknown>;
  const ranLogin = (log: Entry[]) =>
    log.some((entry) => Array.isArray(entry.args) && entry.args.includes("--login"));
  const methods = (log: Entry[]) =>
    log.flatMap((entry) => (typeof entry.method === "string" ? [entry.method] : []));

  it("uses a signed-in program's sign-in with no Google page, and names its plan tier", async () => {
    const agy = program({
      acp: { tier: TIER, models: GEMINI, turns: [] },
      login: { stdout: LOGIN_WORDS, readCode: true, exit: 0 },
    });
    const offered: unknown[] = [];
    const backend = new AntigravityAuthBackend({
      program: agy.program,
      onOffered: (accountId, models) => offered.push([accountId, models]),
    });
    const ref = account();
    const login = bridge("4/0Abc-code");

    await backend.login({ ...ref, type: "oauth", bridge: login.value });

    expect(ranLogin(agy.log())).toBe(false);
    expect(login.opened).toEqual([]);
    expect(login.prompts).toEqual([]);
    // The check opens a conversation and closes it; it sends no prompt.
    expect(methods(agy.log())).toEqual(["initialize", "session/new", "session/close"]);
    expect(agy.log()).toContainEqual({
      method: "session/new",
      params: { cwd: join(ref.dir, "check"), mcpServers: [] },
    });
    // It runs in the account's own folder, never the person's Antigravity folder,
    // with the program's account line hidden, and leaves that folder behind it.
    expect(agy.log()[0]).toEqual({
      args: ["acp", "--gemini-dir", join(ref.dir, "check")],
      env: { AGY_CLI_DISABLE_AUTO_UPDATE: "1", AGY_CLI_HIDE_ACCOUNT_INFO: "1" },
    });
    expect(existsSync(join(ref.dir, "check"))).toBe(false);
    expect(await backend.health(ref)).toEqual({
      state: "healthy",
      authType: "oauth",
      identity: { plan: TIER },
    });
    expect(offered).toEqual([[ref.accountId, GEMINI]]);
  });

  it.each([
    ["signed out", { auth: "required", turns: [] }],
    ["silent", { silent: true, turns: [] }],
    ["exiting", { exitAt: "session/new", turns: [] }],
    ["malformed", { malformedAt: "session/new", turns: [] }],
  ] satisfies [string, AgyScenario][])(
    "runs Google's sign-in when the program is %s",
    async (_case, acp) => {
      const agy = program({ acp, login: { stdout: LOGIN_WORDS, readCode: true, exit: 0 } });
      const backend = new AntigravityAuthBackend({ program: agy.program, checkTimeoutMs: 1_000 });
      const ref = account();
      const login = bridge("4/0Abc-code");

      await backend.login({ ...ref, type: "oauth", bridge: login.value });

      expect(methods(agy.log())).toContain("initialize");
      expect(ranLogin(agy.log())).toBe(true);
      expect(login.opened).toEqual([LINK]);
      expect(agy.log().at(-1)).toEqual({ code: "4/0Abc-code" });
      expect((await backend.health(ref)).identity).toBeUndefined();
    },
    // The silent case waits out its 1 s check; its fastest Mac run took 1.06 s (docs/test-cohorts.md, "Budgets").
    10_000,
  );

  it("signs in with another Google account with no check, forgetting the tier it read", async () => {
    const agy = program({
      acp: { tier: TIER, turns: [] },
      login: { stdout: LOGIN_WORDS, readCode: true, exit: 0 },
    });
    const backend = new AntigravityAuthBackend({ program: agy.program });
    const ref = account();
    await backend.login({ ...ref, type: "oauth", bridge: bridge().value });
    expect((await backend.health(ref)).identity).toEqual({ plan: TIER });
    const checks = methods(agy.log()).length;

    await backend.login({
      ...ref,
      type: "oauth",
      again: true,
      another: true,
      bridge: bridge("4/0Abc-code").value,
    });

    expect(methods(agy.log())).toHaveLength(checks);
    expect(ranLogin(agy.log())).toBe(true);
    expect((await backend.health(ref)).identity).toBeUndefined();
  });

  it("adds an account without the program's own sign-in only when the check opened a session", async () => {
    // Formal verification of the plan's one rule, over generated programs:
    // whatever the program answers, the sign-in skipped Google's page only
    // if the program's log shows a conversation it opened, and the check
    // never sends a prompt. Fixed seed, so a failure replays.
    const next = seededRandom(8539);
    const tiers = [undefined, TIER, "", "Google AI Pro"];
    const steps = ["initialize", "session/new", "session/close"] as const;
    // Each case plays one answer at one step of the check, or none.
    const answers = [
      () => ({}),
      () => ({ authAt: pickFrom(next, steps) }),
      () => ({ exitAt: pickFrom(next, steps) }),
      () => ({ malformedAt: pickFrom(next, steps) }),
      () => ({ silent: true as const }),
    ];
    for (let index = 0; index < 40; index += 1) {
      const tier = pickFrom(next, tiers);
      const acp = {
        ...pickFrom(next, answers)(),
        ...(tier !== undefined ? { tier } : {}),
        turns: [],
      };
      const agy = program({ acp, login: { stdout: "", exit: 0 } });
      const backend = new AntigravityAuthBackend({ program: agy.program, checkTimeoutMs: 600 });
      const ref = account();

      await backend.login({ ...ref, type: "oauth", bridge: bridge().value });

      const log = agy.log();
      const opened = log.some((entry) => typeof entry.created === "string");
      const context = JSON.stringify({ index, acp, log });
      if (!ranLogin(log)) expect(opened, context).toBe(true);
      expect(methods(log), context).not.toContain("session/prompt");
    }
    // 40 sign-ins, each starting the stand-in program up to twice; the fastest
    // of three Mac runs took 13.1 s (docs/test-cohorts.md, "Budgets").
  }, 70_000);
});

describe("reading the Antigravity allowance", () => {
  it("runs the usage report with the program's automatic update off and its account line hidden", async () => {
    // The program's real answer, its conversation id replaced.
    const report = readFileSync("tests/fixtures/antigravity/usage-report.json", "utf8");
    const agy = program({ print: { stdout: report, exit: 0 } });

    const read = await readUsageReport({
      launch: agy.launch(["-p", "/usage", "--output-format", "json"]),
    });

    expect(read).toMatchObject({ status: "ok", windows: [{ windowId: "seven_day" }] });

    expect(agy.log()).toEqual([
      {
        args: ["-p", "/usage", "--output-format", "json"],
        env: { AGY_CLI_DISABLE_AUTO_UPDATE: "1", AGY_CLI_HIDE_ACCOUNT_INFO: "1" },
      },
    ]);
  });

  it("stops a report that never answers, and reads it as nothing", async () => {
    // The report's wait is held still until the stand-in has started and can
    // hear the stop; on a loaded computer a real 200 ms ran out before it
    // had (merge batch send-back), so the stop went unrecorded.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const agy = program({ print: { hang: true } });
      const reading = readUsageReport({ launch: agy.launch(["-p", "/usage"]), waitMs: 200 });
      while (agy.log().length === 0) await new Promise((resolve) => setImmediate(resolve));
      vi.advanceTimersByTime(200);
      const read = await reading;

      expect(read.status).toBe("unreadable");
      expect(agy.log()).toContainEqual({ stopped: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends a stopped report even while a program it started holds its output open", async () => {
    // Review of the restored allowance: a stopped read must end, or every
    // later Recheck waits behind it.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let helper: number | undefined;
    try {
      const agy = program({ print: { hang: true, holdOutput: true } });
      const reading = readUsageReport({ launch: agy.launch(["-p", "/usage"]), waitMs: 200 });
      while (helper === undefined) {
        await new Promise((resolve) => setImmediate(resolve));
        helper = agy.log().find((entry) => typeof entry.helper === "number")?.helper as
          | number
          | undefined;
      }
      vi.advanceTimersByTime(200);
      while (!agy.log().some((entry) => entry.stopped === true)) {
        await new Promise((resolve) => setImmediate(resolve));
      }
      vi.advanceTimersByTime(STOP_GRACE_MS);
      // Real time again, so a read that never ends shows as one.
      vi.useRealTimers();
      const ended = await Promise.race([
        reading,
        new Promise((resolve) => setTimeout(() => resolve("still reading"), 2_000)),
      ]);

      expect(ended).toMatchObject({ status: "unreadable" });
    } finally {
      vi.useRealTimers();
      if (helper !== undefined) process.kill(helper);
    }
  });
});
