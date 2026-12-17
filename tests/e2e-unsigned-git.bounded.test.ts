import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { hostEnv } from "../src/core/hostEnv";
import { hermeticEnv } from "./e2e/launch";
import { MIC_PREFLIGHT } from "./e2e/micPreflight";
import { disableGitSigning, UNSIGNED_GIT_CONFIG, withUnsignedGit } from "./e2e/unsignedGit";
import { withoutLoadLine } from "./helpers/noLoadLine";
import { scratchDir } from "./helpers/scratchDirs";

/**
 * Bounded check for e2e git signing isolation: every e2e journey's throwaway
 * git repo commits and tags with `commit.gpgsign`, `tag.gpgsign` and
 * `tag.forceSignAnnotated` off, so a developer's global or system signing
 * setup (such as 1Password) is never invoked by a journey run.
 *
 * Covers every combination of signing config (global + repo-local) and
 * inherited `GIT_CONFIG_COUNT` states against real `git`, `hermeticEnv`,
 * `hostEnv` forwarding, explicit `-c` override, and a real Playwright worker
 * launched through `tests/e2e/globalSetup.ts`.
 */
vi.setConfig({ testTimeout: 30_000 });

const repoRoot = resolve(__dirname, "..");
const fixturesDir = join(__dirname, "fixtures", "unsigned-git");
const playwrightCli = join(repoRoot, "node_modules", "@playwright", "test", "cli.js");
const playwrightConfig = join(fixturesDir, "playwright.config.ts");

afterAll(() => {
  rmSync(join(fixturesDir, "test-results"), { recursive: true, force: true });
});

type GlobalSigningMode = "none" | "commit-only" | "tag-only" | "annotated-tag-only" | "all-signing";

const GLOBAL_SIGNING_MODES: readonly GlobalSigningMode[] = [
  "none",
  "commit-only",
  "tag-only",
  "annotated-tag-only",
  "all-signing",
];

type InheritedState = {
  name: string;
  env: Record<string, string>;
  expectsAbbrev: boolean;
};

const INHERITED_STATES: readonly InheritedState[] = [
  { name: "absent", env: {}, expectsAbbrev: false },
  {
    name: "empty-with-stray",
    env: { GIT_CONFIG_COUNT: "", GIT_CONFIG_KEY_0: "stale.key", GIT_CONFIG_VALUE_0: "1" },
    expectsAbbrev: false,
  },
  {
    name: "unrelated",
    env: { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.abbrev", GIT_CONFIG_VALUE_0: "12" },
    expectsAbbrev: true,
  },
  {
    name: "conflicting-mixed",
    env: {
      GIT_CONFIG_COUNT: "4",
      GIT_CONFIG_KEY_0: "commit.gpgSign",
      GIT_CONFIG_VALUE_0: "true",
      GIT_CONFIG_KEY_1: "core.abbrev",
      GIT_CONFIG_VALUE_1: "12",
      GIT_CONFIG_KEY_2: "tag.gpgSign",
      GIT_CONFIG_VALUE_2: "true",
      GIT_CONFIG_KEY_3: "tag.forceSignAnnotated",
      GIT_CONFIG_VALUE_3: "true",
    },
    expectsAbbrev: true,
  },
  {
    name: "bogus-huge-count",
    env: {
      GIT_CONFIG_COUNT: "999999999999",
      GIT_CONFIG_KEY_0: "core.abbrev",
      GIT_CONFIG_VALUE_0: "12",
      GIT_CONFIG_KEY_999999999: "core.autocrlf",
      GIT_CONFIG_VALUE_999999999: "false",
    },
    expectsAbbrev: true,
  },
  {
    name: "missing-value",
    env: {
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "core.abbrev",
      GIT_CONFIG_VALUE_0: "12",
      GIT_CONFIG_KEY_1: "broken.key",
    },
    expectsAbbrev: true,
  },
];

function createSigningTrap(dir: string, mode: GlobalSigningMode) {
  const trapLog = join(dir, "signer-invoked.log");
  const trapScript = join(dir, "fail-signer.sh");
  writeFileSync(
    trapScript,
    `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(trapLog)}\nexit 1\n`,
  );
  chmodSync(trapScript, 0o755);

  const lines = [
    "[user]",
    "\tname = Fixture",
    "\temail = fixture@localhost",
    "\tsigningkey = ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMockKey",
    "[gpg]",
    "\tformat = ssh",
    '[gpg "ssh"]',
    `\tprogram = ${trapScript}`,
  ];
  if (mode === "commit-only" || mode === "all-signing") {
    lines.push("[commit]", "\tgpgsign = true");
  }
  if (mode === "tag-only" || mode === "annotated-tag-only" || mode === "all-signing") {
    lines.push("[tag]");
    if (mode === "tag-only" || mode === "all-signing") lines.push("\tgpgsign = true");
    if (mode === "annotated-tag-only" || mode === "all-signing") {
      lines.push("\tforceSignAnnotated = true");
    }
  }
  const gitconfig = join(dir, "global.gitconfig");
  writeFileSync(gitconfig, `${lines.join("\n")}\n`);
  return { gitconfig, trapLog };
}

function initRepo(dir: string, localSigning: boolean, env: NodeJS.ProcessEnv): string {
  const repo = join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  execFileSync("git", ["init", "--quiet", "--initial-branch=main", repo], { env, stdio: "pipe" });
  if (localSigning) {
    for (const [key] of UNSIGNED_GIT_CONFIG) {
      execFileSync("git", ["-C", repo, "config", key, "true"], { env, stdio: "pipe" });
    }
  }
  return repo;
}

function assertCleanConfigIndices(env: NodeJS.ProcessEnv): void {
  const count = Number(env.GIT_CONFIG_COUNT);
  expect(Number.isInteger(count) && count >= UNSIGNED_GIT_CONFIG.length).toBe(true);
  for (const name of Object.keys(env)) {
    const match = /^GIT_CONFIG_(?:KEY|VALUE)_(\d+)$/.exec(name);
    if (match) expect(Number(match[1])).toBeLessThan(count);
  }
}

describe("e2e unsigned git environment (bounded check)", () => {
  it("trap signing config fails a bare commit without unsigned overrides", () => {
    const dir = scratchDir("infinitary-unsigned-git-trap-");
    const { gitconfig, trapLog } = createSigningTrap(dir, "all-signing");
    const rawEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      HOME: dir,
      GIT_CONFIG_GLOBAL: gitconfig,
      GIT_CONFIG_NOSYSTEM: "1",
    };
    const repo = initRepo(dir, false, rawEnv);

    const attempt = spawnSync("git", ["-C", repo, "commit", "--allow-empty", "-m", "should-sign"], {
      env: rawEnv,
      encoding: "utf8",
    });

    expect(attempt.status).not.toBe(0);
    expect(existsSync(trapLog)).toBe(true);
  });

  it("keeps commits and tags unsigned across every global signing mode and inherited GIT_CONFIG_COUNT state", () => {
    const baseDir = scratchDir("infinitary-unsigned-git-bounded-");
    let cases = 0;

    for (const mode of GLOBAL_SIGNING_MODES) {
      for (const state of INHERITED_STATES) {
        const caseDir = join(baseDir, `${mode}-${state.name}`);
        mkdirSync(caseDir, { recursive: true });
        const { gitconfig, trapLog } = createSigningTrap(caseDir, mode);
        const input: NodeJS.ProcessEnv = {
          PATH: process.env.PATH,
          HOME: caseDir,
          GIT_CONFIG_GLOBAL: gitconfig,
          GIT_CONFIG_NOSYSTEM: "1",
          ...state.env,
        };

        const applied = withUnsignedGit(input);
        const appliedTwice = withUnsignedGit(applied);
        expect(appliedTwice).toEqual(applied);
        assertCleanConfigIndices(applied);

        const mutated: NodeJS.ProcessEnv = { ...input };
        disableGitSigning(mutated);
        expect(mutated).toEqual(applied);

        const repo = initRepo(caseDir, mode === "all-signing", applied);
        const runGit = (...args: string[]) =>
          execFileSync("git", ["-C", repo, ...args], {
            env: applied,
            encoding: "utf8",
            stdio: "pipe",
          }).trim();

        expect(runGit("config", "--get", "commit.gpgsign")).toBe("false");
        expect(runGit("config", "--get", "tag.gpgsign")).toBe("false");
        expect(runGit("config", "--get", "tag.forceSignAnnotated")).toBe("false");
        if (state.expectsAbbrev) {
          expect(runGit("config", "--get", "core.abbrev")).toBe("12");
        }

        runGit("commit", "--allow-empty", "-m", "seed commit");
        runGit("tag", "v-light");
        runGit("tag", "-m", "annotated tag", "v-annotated");
        expect(existsSync(trapLog)).toBe(false);
        cases += 1;
      }
    }

    expect(cases).toBe(GLOBAL_SIGNING_MODES.length * INHERITED_STATES.length);
  });

  it("applies unsigned git settings in hermeticEnv, survives hostEnv, and still respects explicit -c commit.gpgsign=true", () => {
    const dir = scratchDir("infinitary-unsigned-git-hermetic-");
    const { gitconfig, trapLog } = createSigningTrap(dir, "all-signing");
    const saved = new Map<string, string | undefined>();
    const snapshotGitConfig = () => {
      for (const key of Object.keys(process.env)) {
        if (key.startsWith("GIT_CONFIG_") && !saved.has(key)) saved.set(key, process.env[key]);
      }
    };
    const clearGitConfig = () => {
      for (const key of Object.keys(process.env)) {
        if (key.startsWith("GIT_CONFIG_")) {
          if (!saved.has(key)) saved.set(key, process.env[key]);
          delete process.env[key];
        }
      }
    };
    snapshotGitConfig();
    clearGitConfig();
    Object.assign(process.env, {
      GIT_CONFIG_GLOBAL: gitconfig,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_COUNT: "2",
      GIT_CONFIG_KEY_0: "core.abbrev",
      GIT_CONFIG_VALUE_0: "12",
      GIT_CONFIG_KEY_1: "commit.gpgsign",
      GIT_CONFIG_VALUE_1: "true",
    });
    try {
      const env = hermeticEnv({
        userDataDir: join(dir, "userData"),
        homeDir: join(dir, "home"),
        loopbackPort: "40123",
      });
      assertCleanConfigIndices(env);

      // Simulate the launched app's process.env so hostEnv() inherits GIT_CONFIG_* with no extra.
      clearGitConfig();
      for (const [key, value] of Object.entries(env)) {
        if (key.startsWith("GIT_CONFIG_")) {
          if (!saved.has(key)) saved.set(key, undefined);
          process.env[key] = value;
        }
      }
      const crewEnv = hostEnv();
      const repo = initRepo(dir, true, crewEnv);
      const runGit = (...args: string[]) =>
        execFileSync("git", ["-C", repo, ...args], {
          env: crewEnv,
          encoding: "utf8",
          stdio: "pipe",
        }).trim();

      expect(runGit("config", "--get", "core.abbrev")).toBe("12");
      expect(runGit("config", "--get", "commit.gpgsign")).toBe("false");
      expect(runGit("config", "--get", "tag.gpgsign")).toBe("false");
      expect(runGit("config", "--get", "tag.forceSignAnnotated")).toBe("false");
      runGit("commit", "--allow-empty", "-m", "crew commit");
      runGit("tag", "v-crew");
      runGit("tag", "-m", "annotated crew tag", "v-crew-ann");
      expect(existsSync(trapLog)).toBe(false);

      // An explicit -c override on the command line still wins if a caller intentionally tests signing.
      const explicitSign = spawnSync(
        "git",
        ["-C", repo, "-c", "commit.gpgsign=true", "commit", "--allow-empty", "-m", "explicit"],
        { env: crewEnv, encoding: "utf8" },
      );
      expect(explicitSign.status).not.toBe(0);
      expect(existsSync(trapLog)).toBe(true);
    } finally {
      for (const key of Object.keys(process.env)) {
        if (key.startsWith("GIT_CONFIG_") && !saved.has(key)) delete process.env[key];
      }
      for (const [key, value] of saved.entries()) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("runs a real Playwright worker through globalSetup without invoking the global signing program", () => {
    const dir = scratchDir("infinitary-unsigned-git-pw-");
    const { gitconfig, trapLog } = createSigningTrap(dir, "all-signing");
    const pwTmp = scratchDir("infinitary-unsigned-git-pw-tmp-");
    const outputDir = join(dir, "pw-output");

    const childEnv: NodeJS.ProcessEnv = {
      ...withoutLoadLine(process.env),
      TMPDIR: pwTmp,
      GIT_CONFIG_GLOBAL: gitconfig,
      GIT_CONFIG_NOSYSTEM: "1",
      [MIC_PREFLIGHT]: "0",
      INFINITARY_FIXTURE_OUTPUT: outputDir,
      PLAYWRIGHT_LAST_RUN_OUTPUT_FILE: join(dir, ".last-run.json"),
    };
    // Clear any inherited GIT_CONFIG_COUNT/PARAMETERS so only globalSetup disables signing.
    for (const key of Object.keys(childEnv)) {
      if (
        key === "GIT_CONFIG_COUNT" ||
        key === "GIT_CONFIG_PARAMETERS" ||
        /^GIT_CONFIG_(?:KEY|VALUE)_\d+$/.test(key)
      ) {
        delete childEnv[key];
      }
    }
    delete childEnv.INFINITARY_UNIT_TEMP_ROOT_OWNED;
    delete childEnv.INFINITARY_E2E_RUN;

    const run = spawnSync(process.execPath, [playwrightCli, "test", "--config", playwrightConfig], {
      cwd: repoRoot,
      env: childEnv,
      encoding: "utf8",
      timeout: 30_000,
    });

    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    expect(`${run.stdout}\n${run.stderr}`).toContain("1 passed");
    expect(existsSync(trapLog)).toBe(false);
  });
});
