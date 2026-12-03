import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { ClaudeAuthBackend, MADE_LOGIN_FILE } from "../../src/core/claude/claudeAuth";
import type { RunClaude } from "../../src/core/claude/claudeCli";
import { claudeCredentialStamp } from "../../src/core/claude/claudeQuota";
import { scratchDir } from "./scratchDirs";

/**
 * A Claude account on a computer that runs work, through the backend that
 * computer signs in with (`pasteCode`), in its data folder's vault:
 *
 * - `made`: a sign-in from a pasted code into the account's own folder,
 *   beside the terminal's, as every sign-in there makes one now;
 * - `made-earlier`: the terminal's login, with the record a sign-in from a
 *   pasted code kept before accounts had folders there (`MADE_LOGIN_FILE`);
 * - `adopted`: an account connected before accounts had folders there, on
 *   the terminal's login that was there already, with no record.
 *
 * Claude's client is a stand-in whose store, in whichever folder, names the
 * one account it holds, and whose `auth logout` signs that folder out.
 */
export function claudeOnComputer(dataDir: string, how: "made" | "made-earlier" | "adopted") {
  // Nested, so the account's own folder beside it stays in this scratch folder.
  const terminal = join(scratchDir("infinitary-computer-claude-"), ".claude");
  mkdirSync(terminal, { mode: 0o700 });
  const ownFolder = join(dirname(terminal), ".claude-infinitary-claude");
  const seen = { logins: 0, logouts: [] as string[] };
  const signedInAt = (folder: string) => existsSync(join(folder, "credential"));
  const run: RunClaude = async (args, folder, options) => {
    if (args[0] === "auth" && args[1] === "login") {
      seen.logins += 1;
      options?.onStdout?.("visit: https://claude.com/cai/oauth/authorize?code=true&state=s\n");
      await options?.paste;
      writeFileSync(join(folder, "credential"), "opaque");
      return { code: 0, stdout: "", stderr: "" };
    }
    if (args[0] === "auth" && args[1] === "logout") {
      seen.logouts.push(basename(folder));
      rmSync(join(folder, "credential"), { force: true });
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 0, stdout: JSON.stringify({ loggedIn: signedInAt(folder) }), stderr: "" };
  };
  const present = {
    state: "present",
    auth: { accessToken: "opaque" },
    identity: { accountUuid: "account-a" },
  } as const;
  const backend = new ClaudeAuthBackend({
    run,
    available: () => true,
    readStore: async (folder) => (signedInAt(folder) ? present : { state: "absent" }),
    configDir: () => terminal,
    pasteCode: true,
  });
  const account = join(dataDir, "accounts", CLAUDE_PROVIDER_ID, "acct_claude");
  mkdirSync(account, { recursive: true });
  if (how !== "made") writeFileSync(join(terminal, "credential"), "already here");
  if (how === "made-earlier") {
    const { login } = claudeCredentialStamp(present);
    writeFileSync(join(account, MADE_LOGIN_FILE), JSON.stringify({ version: 1, login, at: 1 }));
  }
  const signIn =
    how === "made"
      ? backend.login({
          providerId: CLAUDE_PROVIDER_ID,
          accountId: "acct_claude",
          dir: account,
          type: "oauth",
          bridge: { prompt: async () => "code#s", notify: () => {}, openExternal: async () => {} },
        })
      : Promise.resolve();
  return {
    signIn,
    seen,
    /** Whether a login Firstmate made, or the one there before, is still signed in. */
    signedIn: () => signedInAt(how === "made" ? ownFolder : terminal),
    ownFolder,
    /** What the work's own run passes to sign an account's logins out. */
    signOutClaude: async (accountDir: string) =>
      (
        await backend.logout({
          providerId: CLAUDE_PROVIDER_ID,
          accountId: basename(accountDir),
          dir: accountDir,
        })
      ).login,
  };
}
