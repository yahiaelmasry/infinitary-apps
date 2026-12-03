import { mkdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AuthNotice } from "@shared/providers";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { describe, expect, it } from "vitest";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { HostKeychain, HostKeychainOutcome, HostKeychainQuery } from "../host";
import type { AuthInteractionBridge } from "../pi/piAuth";
import {
  CLAUDE_LOGIN_UNFINISHED_TEXT,
  CLAUDE_LOGIN_UNFINISHED_THERE_TEXT,
  CLAUDE_LOGIN_UNREADABLE_THERE_TEXT,
  ClaudeAuthBackend,
} from "./claudeAuth";
import type { RunClaude } from "./claudeCli";
import { keychainAccountName, keychainServiceFor, readClaudeStore } from "./claudeQuota";
import { resetStoreLeasesForTest, runExclusiveStoreTask } from "./claudeStoreLease";

/**
 * Signing a Claude account in again into its own folder uses a login Claude
 * says is there and starts a replacement only from current, consistent
 * evidence. These cases exercise that decision through the account backend
 * and the evidence reader on a computer that runs work (`pasteCode`), with
 * injected clients and Keychain answers under a scratch home. They never
 * touch a real credential or Keychain.
 */

const ENV = { HOME: "", USER: "kun" };

/**
 * A scratch home whose account `acct_adopt` already signed in into its own
 * folder (`dir`) beside the terminal's (`terminal`).
 */
function home(): {
  home: string;
  terminal: string;
  dir: string;
  vault: string;
  env: NodeJS.ProcessEnv;
} {
  const root = scratchDir("infinitary-claude-adopt-");
  const terminal = join(root, ".claude");
  mkdirSync(terminal, { mode: 0o700 });
  const dir = join(root, ".claude-infinitary-adopt");
  mkdirSync(dir, { mode: 0o700 });
  const vault = scratchDir("infinitary-claude-adopt-vault-");
  writeFileSync(join(vault, "claude-folder.json"), JSON.stringify({ version: 1, configDir: dir }));
  return { home: root, terminal, dir, vault, env: { ...ENV, HOME: root } };
}

function bridge(): AuthInteractionBridge & { notices: AuthNotice[] } {
  const notices: AuthNotice[] = [];
  return {
    notices,
    prompt: async () => "unused",
    notify: (notice) => notices.push(notice),
    openExternal: async () => {
      throw new Error("the decision must not open a browser");
    },
  };
}

function loginOf(backend: ClaudeAuthBackend, relay: AuthInteractionBridge, vault: string) {
  return backend.login({
    providerId: CLAUDE_PROVIDER_ID,
    accountId: "acct_adopt",
    dir: vault,
    type: "oauth",
    bridge: relay,
    again: true,
  });
}

function keychain(find: HostKeychainOutcome): HostKeychain & {
  finds: HostKeychainQuery[];
  reads: number;
} {
  const found: HostKeychain & { finds: HostKeychainQuery[]; reads: number } = {
    finds: [],
    reads: 0,
    findGenericPassword: async (query) => {
      found.finds.push(query);
      return find;
    },
    readGenericPassword: async () => {
      found.reads += 1;
      return { kind: "absent" };
    },
  };
  return found;
}

/** What Claude Code leaves in its store with no login in it. */
const CLAUDE_LEFTOVERS = [
  ["only a remote-device key", { coworkRemoteDevice: { deviceId: "device-1", key: "k" } }],
  [
    "a login Claude blanked",
    { claudeAiOauth: { accessToken: "", refreshToken: "", expiresAt: 0, scopes: [] } },
  ],
] as const;

function lapsedFile(dir: string): void {
  writeFileSync(
    join(dir, ".credentials.json"),
    JSON.stringify({
      claudeAiOauth: { accessToken: "stale", expiresAt: 1, refreshTokenExpiresAt: 1 },
    }),
  );
}

function client(signedIn: boolean): { run: RunClaude; calls: string[][] } {
  const calls: string[][] = [];
  const run: RunClaude = async (args) => {
    calls.push(args);
    if (args[1] === "login") return { code: 0, stdout: "", stderr: "" };
    return {
      code: signedIn ? 0 : 1,
      stdout: JSON.stringify({ loggedIn: signedIn, authMethod: signedIn ? "claude.ai" : "none" }),
      stderr: "",
    };
  };
  return { run, calls };
}

function backendFor(
  terminal: string,
  env: NodeJS.ProcessEnv,
  passwords: HostKeychain,
  run: RunClaude,
): ClaudeAuthBackend {
  return new ClaudeAuthBackend({
    run,
    available: () => true,
    keychain: passwords,
    configDir: () => terminal,
    pasteCode: true,
    readStore: (configDir, options) =>
      readClaudeStore(configDir, { ...options, keychain: passwords, env }),
  });
}

describe("Claude sign-in again into an account's own folder on a computer that runs work", () => {
  it("asks Claude before a lookup miss and adopts a signed-in answer", async () => {
    const { terminal, dir, vault, env } = home();
    const passwords = keychain({ kind: "absent" });
    const claude = client(true);
    const relay = bridge();

    await loginOf(backendFor(terminal, env, passwords, claude.run), relay, vault);

    expect(claude.calls.some((args) => args[1] === "login")).toBe(false);
    expect(claude.calls[0]).toEqual(["auth", "status", "--json"]);
    expect(relay.notices.map((notice) => notice.message).join(" ")).toMatch(
      /login on this computer/i,
    );
    // Each miss is definite: this USER's name, then any account of the
    // folder's own service, before Claude's answer and again after it.
    const miss = [
      { service: keychainServiceFor(dir, env), account: keychainAccountName(env) },
      { service: keychainServiceFor(dir, env) },
    ];
    expect(passwords.finds).toEqual([...miss, ...miss]);
    expect(passwords.reads).toBe(0);
  });

  it("reads a present Keychain item hidden by a lapsed credential file as signed in", async () => {
    const { terminal, dir, vault, env } = home();
    lapsedFile(dir);
    const passwords = keychain({ kind: "found" });
    const backend = backendFor(terminal, env, passwords, client(false).run);

    expect(await readClaudeStore(dir, { keychain: passwords, env })).toMatchObject({
      state: "present",
    });
    expect(passwords.finds.every((query) => query.service === keychainServiceFor(dir, env))).toBe(
      true,
    );
    expect(passwords.finds.every((query) => query.account === "kun")).toBe(true);
    const health = await backend.health({
      providerId: CLAUDE_PROVIDER_ID,
      accountId: "acct_adopt",
      dir: vault,
    });
    expect(health.state).not.toBe("needs_reauth");
  });

  // INF-6214 reproduced the refusal on Windows 11 with Claude Code's own
  // leftovers: a sign-out keeps a remote-device key and drops the login (G),
  // and a refused renewal blanks the login's tokens in place (H). Claude
  // says it is signed out, so the add starts Claude's sign-in, which saves
  // its login beside the entries already in the file.
  for (const [shape, leftover] of CLAUDE_LEFTOVERS) {
    it(`starts Claude's sign-in over a file holding ${shape}`, async () => {
      const { terminal, dir, vault, env } = home();
      const file = join(dir, ".credentials.json");
      writeFileSync(file, JSON.stringify(leftover));
      expect(await readClaudeStore(dir, { keychain: keychain({ kind: "absent" }), env })).toEqual({
        state: "absent",
      });

      const claude = client(false);
      const run: RunClaude = async (args, configDir, options) => {
        if (args[1] === "login") {
          writeFileSync(
            file,
            JSON.stringify({
              ...leftover,
              claudeAiOauth: { accessToken: "fresh", refreshToken: "r", expiresAt: 9e15 },
            }),
          );
        }
        return claude.run(args, configDir, options);
      };
      await loginOf(backendFor(terminal, env, keychain({ kind: "absent" }), run), bridge(), vault);
      expect(claude.calls[0]).toEqual(["auth", "status", "--json"]);
      expect(claude.calls.some((args) => args[1] === "login")).toBe(true);
    });
  }

  // On a Mac, Claude Code keeps its login, and these leftovers, in the
  // Keychain item instead.
  for (const [shape, leftover] of CLAUDE_LEFTOVERS) {
    it(`starts Claude's sign-in over a Keychain item holding ${shape}`, async () => {
      const { terminal, dir, vault, env } = home();
      let stored: object = leftover;
      let modifiedAt = "20261123090000Z";
      const passwords: HostKeychain = {
        findGenericPassword: async () => ({ kind: "found", account: env.USER, modifiedAt }),
        readGenericPassword: async () => ({ kind: "value", value: JSON.stringify(stored) }),
      };
      expect(await readClaudeStore(dir, { keychain: passwords, env })).toEqual({
        state: "absent",
      });

      const claude = client(false);
      const run: RunClaude = async (args, configDir, options) => {
        if (args[1] === "login") {
          stored = {
            ...leftover,
            claudeAiOauth: { accessToken: "fresh", refreshToken: "r", expiresAt: 9e15 },
          };
          modifiedAt = "20261123090100Z";
        }
        return claude.run(args, configDir, options);
      };
      await loginOf(backendFor(terminal, env, passwords, run), bridge(), vault);
      expect(claude.calls[0]).toEqual(["auth", "status", "--json"]);
      expect(claude.calls.some((args) => args[1] === "login")).toBe(true);
      expect(await readClaudeStore(dir, { keychain: passwords, env })).toMatchObject({
        state: "present",
        auth: { accessToken: "fresh" },
      });
    });
  }

  it("treats a directory where the credential file should be as unreadable", async () => {
    const { dir, env } = home();
    mkdirSync(join(dir, ".credentials.json"));
    expect(await readClaudeStore(dir, { keychain: keychain({ kind: "absent" }), env })).toEqual({
      state: "unreadable",
    });
  });

  it("INF-2317: reads the saved sign-in as signed in despite its passed refresh date", async () => {
    const { terminal, dir, vault, env } = home();
    lapsedFile(dir);
    expect(
      await readClaudeStore(dir, { keychain: keychain({ kind: "absent" }), env }),
    ).toMatchObject({ state: "present" });
    const health = await backendFor(
      terminal,
      env,
      keychain({ kind: "absent" }),
      client(false).run,
    ).health({ providerId: CLAUDE_PROVIDER_ID, accountId: "acct_adopt", dir: vault });
    expect(health.state).not.toBe("needs_reauth");
  });

  it("INF-2319: the row's Sign in over that saved sign-in runs Claude's login, and the fresh one counts", async () => {
    // The row offers Sign in only once Anthropic refused the saved sign-in,
    // and using it once more would change nothing.
    // INF-2400: reproduce a rewrite within the file date's resolution without
    // depending on how quickly this host finishes the stand-in login.
    const { terminal, dir, vault, env } = home();
    lapsedFile(dir);
    const file = join(dir, ".credentials.json");
    const writtenSeconds = 2000;
    utimesSync(file, writtenSeconds, writtenSeconds);
    const calls: string[][] = [];
    const run: RunClaude = async (args, configDir) => {
      calls.push(args);
      if (args[1] === "login") {
        writeFileSync(
          join(configDir, ".credentials.json"),
          JSON.stringify({
            claudeAiOauth: { accessToken: "fresh", expiresAt: 9e15, refreshTokenExpiresAt: 9e15 },
          }),
        );
        utimesSync(file, writtenSeconds, writtenSeconds);
        expect(statSync(file).mtimeMs).toBe(writtenSeconds * 1000);
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: JSON.stringify({ loggedIn: true }), stderr: "" };
    };
    const relay = bridge();
    await loginOf(backendFor(terminal, env, keychain({ kind: "absent" }), run), relay, vault);
    expect(calls).toEqual([["auth", "login", "--claudeai"]]);
    expect(
      await readClaudeStore(dir, { keychain: keychain({ kind: "absent" }), env }),
    ).toMatchObject({ state: "present", auth: { accessToken: "fresh" } });
    expect(relay.notices.map((notice) => notice.message).join(" ")).not.toMatch(
      /login on this computer/i,
    );
  });

  // The account's Sign in runs in its own folder, from the browser on this
  // computer and from a pasted code on a computer that runs work.
  describe.each([false, true])(
    "INF-2400: current login evidence in the account's folder (pasteCode=%s)",
    (pasteCode) => {
      it.each([false, true])(
        "compares the actual Keychain credentials across login when its date stays equal (changed=%s)",
        async (changed) => {
          const { terminal, dir, vault, env } = home();
          let token = "cached-before-sign-in";
          const passwords: HostKeychain = {
            findGenericPassword: async () => ({
              kind: "found",
              account: env.USER,
              modifiedAt: "20261102190000Z",
            }),
            readGenericPassword: async (query) => {
              expect(query.interactive).not.toBe(true);
              return {
                kind: "value",
                value: JSON.stringify({ claudeAiOauth: { accessToken: token } }),
              };
            },
          };
          // A background read remembers a credential, then the vendor changes it
          // within the same modification-date tick, before Sign in takes its lease.
          await readClaudeStore(dir, { keychain: passwords, env });
          token = "current-before-sign-in";
          const calls: string[][] = [];
          const backend = new ClaudeAuthBackend({
            available: () => true,
            configDir: () => terminal,
            pasteCode,
            readStore: (configDir, options) =>
              readClaudeStore(configDir, { ...options, keychain: passwords, env }),
            run: async (args) => {
              calls.push(args);
              if (changed) token = "saved-during-sign-in";
              return { code: 0, stdout: "", stderr: "" };
            },
          });
          const pending = backend.login({
            providerId: CLAUDE_PROVIDER_ID,
            accountId: "acct_adopt",
            dir: vault,
            type: "oauth",
            bridge: bridge(),
            again: true,
          });
          if (changed) await pending;
          else
            await expect(pending).rejects.toThrow(
              pasteCode ? CLAUDE_LOGIN_UNFINISHED_THERE_TEXT : CLAUDE_LOGIN_UNFINISHED_TEXT,
            );
          expect(calls).toEqual([["auth", "login", "--claudeai"]]);
          expect(await readClaudeStore(dir, { keychain: passwords, env })).toMatchObject({
            state: "present",
            auth: { accessToken: token },
          });
        },
      );
    },
  );

  it("does not start a sign-in when the empty store turns unreadable while Claude answers", async () => {
    resetStoreLeasesForTest();
    const { terminal, dir, vault } = home();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const blocker = runExclusiveStoreTask(dir, () => held);
    let unreadable = false;
    const claude = client(false);
    const backend = new ClaudeAuthBackend({
      run: async (args, configDir, options) => {
        if (args[1] === "status") unreadable = true;
        return claude.run(args, configDir, options);
      },
      available: () => true,
      configDir: () => terminal,
      pasteCode: true,
      readStore: async () => (unreadable ? { state: "unreadable" } : { state: "absent" }),
    });
    const pending = loginOf(backend, bridge(), vault);
    release();
    await expect(pending).rejects.toThrow(CLAUDE_LOGIN_UNREADABLE_THERE_TEXT);
    expect(claude.calls.some((args) => args[1] === "login")).toBe(false);
    await blocker;
  });
});
