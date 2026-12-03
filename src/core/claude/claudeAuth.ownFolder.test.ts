import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import * as m from "@shared/i18n/messages.generated";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { describe, expect, it } from "vitest";
import {
  accountDir,
  accountRef,
  bridge,
  FOLDER_RECORD,
  fakeClient,
  fakeStore,
  ownFolderAccount,
  unspawnableClient,
} from "../../../tests/helpers/claudeAuthClient";
import { ClaudeAuthBackend } from "./claudeAuth";
import type { RunClaude } from "./claudeCli";
import type { ClaudeStoreRead } from "./claudeQuota";
import { claudeCredentialStamp } from "./claudeQuota";

describe("ClaudeAuthBackend on this computer: each account's own folder", () => {
  const ALREADY_CONNECTED = m.accountsClaudeAlreadyConnected();

  /** The fake store, naming the Claude account a login belongs to, as the stamp reads it. */
  const storeWithAccount = async (configDir: string): Promise<ClaudeStoreRead> => {
    const read = await fakeStore(configDir);
    const account = join(configDir, "account");
    return read.state === "present" && existsSync(account)
      ? { ...read, identity: { accountUuid: readFileSync(account, "utf8") } }
      : read;
  };

  it("signs a first connect in into the account's own folder, never the terminal's, and records it", async () => {
    const client = fakeClient();
    const terminal = accountDir("own-first");
    // A usable terminal login is neither used nor replaced.
    writeFileSync(join(terminal, "credential"), "the-terminal-login");
    const backend = new ClaudeAuthBackend({
      run: client.run,
      available: () => true,
      readStore: fakeStore,
      configDir: () => terminal,
    });
    const vault = accountDir("own-first-vault");
    const ref = { providerId: CLAUDE_PROVIDER_ID, accountId: "acct_7", dir: vault };

    await backend.login({ ...ref, type: "oauth", bridge: bridge() });

    const folder = join(dirname(terminal), ".claude-infinitary-7");
    expect(
      client.calls.filter((call) => call.args[1] === "login").map((call) => call.configDir),
    ).toEqual([folder]);
    expect(client.calls.filter((call) => call.configDir === terminal)).toEqual([]);
    expect(readFileSync(join(terminal, "credential"), "utf8")).toBe("the-terminal-login");
    expect(existsSync(join(folder, "credential"))).toBe(true);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(JSON.parse(readFileSync(join(vault, FOLDER_RECORD), "utf8"))).toEqual({
      version: 1,
      configDir: folder,
    });
    expect(backend.binding(ref)).toEqual({ via: "own-folder", configDir: folder });
  });

  it("refuses a login another account already holds, signs out of its folder and removes it", async () => {
    const calls: { args: string[]; configDir: string }[] = [];
    const run: RunClaude = async (args, configDir) => {
      calls.push({ args, configDir });
      const marker = join(configDir, "credential");
      if (args[1] === "login") {
        writeFileSync(marker, "a-new-login");
        writeFileSync(join(configDir, "account"), "account-a");
        return { code: 0, stdout: "", stderr: "" };
      }
      if (args[1] === "logout") {
        writeFileSync(marker, "");
        return { code: 0, stdout: "", stderr: "" };
      }
      const loggedIn = existsSync(marker) && readFileSync(marker, "utf8").length > 0;
      return { code: loggedIn ? 0 : 1, stdout: JSON.stringify({ loggedIn }), stderr: "" };
    };
    const terminal = accountDir("own-repeat");
    const other = ownFolderAccount(terminal, "2");
    writeFileSync(join(other.folder, "credential"), "the-other-accounts-login");
    writeFileSync(join(other.folder, "account"), "account-a");
    const backend = new ClaudeAuthBackend({
      run,
      available: () => true,
      readStore: storeWithAccount,
      configDir: () => terminal,
    });
    const vault = accountDir("own-repeat-vault");

    await expect(
      backend.login({
        providerId: CLAUDE_PROVIDER_ID,
        accountId: "acct_3",
        dir: vault,
        type: "oauth",
        bridge: bridge(),
        relatedAccounts: [other.ref],
      }),
    ).rejects.toThrow(ALREADY_CONNECTED);

    const folder = join(dirname(terminal), ".claude-infinitary-3");
    const logouts = calls.filter((call) => call.args[1] === "logout");
    expect(logouts.map((call) => call.configDir)).toEqual([folder]);
    expect(existsSync(folder)).toBe(false);
    expect(existsSync(join(vault, FOLDER_RECORD))).toBe(false);
    expect(readFileSync(join(other.folder, "credential"), "utf8")).toBe("the-other-accounts-login");
  });

  it("refuses a login another account holds on an own-folder account's next sign-in, signing that folder out and keeping it", async () => {
    const calls: { args: string[]; configDir: string }[] = [];
    const run: RunClaude = async (args, configDir) => {
      calls.push({ args, configDir });
      const marker = join(configDir, "credential");
      if (args[1] === "login") {
        writeFileSync(marker, "a-new-login");
        writeFileSync(join(configDir, "account"), "account-a");
        return { code: 0, stdout: "", stderr: "" };
      }
      if (args[1] === "logout") {
        writeFileSync(marker, "");
        return { code: 0, stdout: "", stderr: "" };
      }
      const loggedIn = existsSync(marker) && readFileSync(marker, "utf8").length > 0;
      return { code: loggedIn ? 0 : 1, stdout: JSON.stringify({ loggedIn }), stderr: "" };
    };
    const terminal = accountDir("own-again-repeat");
    const other = ownFolderAccount(terminal, "2");
    writeFileSync(join(other.folder, "credential"), "the-other-accounts-login");
    writeFileSync(join(other.folder, "account"), "account-a");
    const mine = ownFolderAccount(terminal, "3");
    const backend = new ClaudeAuthBackend({
      run,
      available: () => true,
      readStore: storeWithAccount,
      configDir: () => terminal,
    });

    await expect(
      backend.login({
        providerId: CLAUDE_PROVIDER_ID,
        accountId: "acct_3",
        dir: mine.ref.dir,
        type: "oauth",
        bridge: bridge(),
        relatedAccounts: [other.ref],
      }),
    ).rejects.toThrow(ALREADY_CONNECTED);

    const logouts = calls.filter((call) => call.args[1] === "logout");
    expect(logouts.map((call) => call.configDir)).toEqual([mine.folder]);
    expect(existsSync(mine.folder)).toBe(true);
    expect(existsSync(join(mine.ref.dir, FOLDER_RECORD))).toBe(true);
    expect(readFileSync(join(other.folder, "credential"), "utf8")).toBe("the-other-accounts-login");
  });

  it("signs an own-folder account out in that folder alone and removes it, leaving the terminal's login", async () => {
    const client = fakeClient();
    const terminal = accountDir("own-logout");
    writeFileSync(join(terminal, "credential"), "the-terminal-login");
    const { folder, ref } = ownFolderAccount(terminal, "1");
    writeFileSync(join(folder, "credential"), "this-accounts-login");
    const backend = new ClaudeAuthBackend({
      run: client.run,
      available: () => true,
      readStore: fakeStore,
      configDir: () => terminal,
    });

    expect(await backend.logout(ref)).toEqual({ login: "signed-out" });

    expect(
      client.calls.filter((call) => call.args[1] === "logout").map((call) => call.configDir),
    ).toEqual([folder]);
    expect(client.calls.filter((call) => call.configDir === terminal)).toEqual([]);
    expect(existsSync(folder)).toBe(false);
    expect(readFileSync(join(terminal, "credential"), "utf8")).toBe("the-terminal-login");
  });

  it("never signs out or deletes a folder a damaged record names that is not an account's own", async () => {
    const client = fakeClient();
    const terminal = accountDir("own-damaged");
    writeFileSync(join(terminal, "credential"), "the-terminal-login");
    const dir = accountDir("own-damaged-vault");
    writeFileSync(join(dir, FOLDER_RECORD), JSON.stringify({ version: 1, configDir: terminal }));
    const backend = new ClaudeAuthBackend({
      run: client.run,
      available: () => true,
      readStore: fakeStore,
      configDir: () => terminal,
    });

    await backend.logout({ providerId: CLAUDE_PROVIDER_ID, accountId: "acct_9", dir });

    expect(client.calls.filter((call) => call.args[1] === "logout")).toEqual([]);
    expect(readFileSync(join(terminal, "credential"), "utf8")).toBe("the-terminal-login");
  });

  it("moves an account still on the terminal's login into its own folder on its Sign in", async () => {
    const client = fakeClient();
    const terminal = accountDir("own-move");
    writeFileSync(join(terminal, "credential"), "the-terminal-login");
    const backend = new ClaudeAuthBackend({
      run: client.run,
      available: () => true,
      readStore: fakeStore,
      configDir: () => terminal,
    });
    const vault = accountDir("own-move-vault");
    const ref = { providerId: CLAUDE_PROVIDER_ID, accountId: "acct_1", dir: vault };
    expect(backend.binding(ref)).toEqual({ via: "default-login" });

    await backend.login({ ...ref, type: "oauth", bridge: bridge(), again: true });

    const folder = join(dirname(terminal), ".claude-infinitary-1");
    expect(
      client.calls.filter((call) => call.args[1] === "login").map((call) => call.configDir),
    ).toEqual([folder]);
    expect(existsSync(join(folder, "credential"))).toBe(true);
    expect(readFileSync(join(terminal, "credential"), "utf8")).toBe("the-terminal-login");
    expect(JSON.parse(readFileSync(join(vault, FOLDER_RECORD), "utf8"))).toEqual({
      version: 1,
      configDir: folder,
    });
    expect(backend.binding(ref)).toEqual({ via: "own-folder", configDir: folder });
  });

  // The captain's answer to review finding F5: an account still on the
  // terminal's login moves into its own folder only as the same person.
  it("refuses a different Claude account on a terminal-login account's move, signing out and removing the new folder", async () => {
    let signsInAs = "account-b";
    const calls: { args: string[]; configDir: string }[] = [];
    const run: RunClaude = async (args, configDir) => {
      calls.push({ args, configDir });
      const marker = join(configDir, "credential");
      if (args[1] === "login") {
        writeFileSync(marker, "a-new-login");
        writeFileSync(join(configDir, "account"), signsInAs);
        return { code: 0, stdout: "", stderr: "" };
      }
      if (args[1] === "logout") {
        writeFileSync(marker, "");
        return { code: 0, stdout: "", stderr: "" };
      }
      const loggedIn = existsSync(marker) && readFileSync(marker, "utf8").length > 0;
      return { code: loggedIn ? 0 : 1, stdout: JSON.stringify({ loggedIn }), stderr: "" };
    };
    const terminal = accountDir("own-move-other");
    writeFileSync(join(terminal, "credential"), "the-terminal-login");
    const backend = new ClaudeAuthBackend({
      run,
      available: () => true,
      readStore: storeWithAccount,
      configDir: () => terminal,
    });
    const vault = accountDir("own-move-other-vault");
    const ref = { providerId: CLAUDE_PROVIDER_ID, accountId: "acct_4", dir: vault };
    // The row's stored login, as the vault keeps it from the terminal's store.
    const formerLogin = claudeCredentialStamp({
      state: "present",
      identity: { accountUuid: "account-a" },
    } as ClaudeStoreRead).login;
    const folder = join(dirname(terminal), ".claude-infinitary-4");

    await expect(
      backend.login({ ...ref, type: "oauth", bridge: bridge(), again: true, formerLogin }),
    ).rejects.toThrow(m.accountsClaudeNotThisAccount());
    expect(calls.filter((call) => call.args[1] === "logout").map((call) => call.configDir)).toEqual(
      [folder],
    );
    expect(existsSync(folder)).toBe(false);
    expect(existsSync(join(vault, FOLDER_RECORD))).toBe(false);
    expect(backend.binding(ref)).toEqual({ via: "default-login" });
    expect(readFileSync(join(terminal, "credential"), "utf8")).toBe("the-terminal-login");

    signsInAs = "account-a";
    await backend.login({ ...ref, type: "oauth", bridge: bridge(), again: true, formerLogin });
    expect(backend.binding(ref)).toEqual({ via: "own-folder", configDir: folder });
  });

  it("tells health which login an account uses: its own folder's, or the terminal's", async () => {
    const terminal = accountDir("login-kind");
    const backend = new ClaudeAuthBackend({
      run: unspawnableClient,
      available: () => true,
      readStore: fakeStore,
      configDir: () => terminal,
    });
    writeFileSync(join(terminal, "credential"), "the-terminal-login");
    const own = ownFolderAccount(terminal, "kind");
    writeFileSync(join(own.folder, "credential"), "this-accounts-login");
    expect((await backend.health(own.ref)).claudeLogin).toBe("own-folder");
    expect((await backend.health(accountRef(accountDir("login-kind-vault")))).claudeLogin).toBe(
      "terminal",
    );
  });

  // Review finding F4: a signed-out account in a folder of its own still
  // says so, so its computer's home knows that computer takes another.
  it("names a signed-out account's own folder as its login", async () => {
    const terminal = accountDir("login-kind-unsigned");
    const backend = new ClaudeAuthBackend({
      run: unspawnableClient,
      available: () => true,
      readStore: fakeStore,
      configDir: () => terminal,
    });
    const own = ownFolderAccount(terminal, "unsigned");
    expect(await backend.health(own.ref)).toEqual({ state: "unsigned", claudeLogin: "own-folder" });
  });

  it("gives health a work side for team and enterprise and a personal side for max and pro", async () => {
    const sides: Record<string, string | undefined> = {};
    for (const plan of ["team", "enterprise", "max", "pro"]) {
      const backend = new ClaudeAuthBackend({
        run: unspawnableClient,
        available: () => true,
        readStore: async () => ({
          state: "present",
          auth: { accessToken: "fixture-token", subscriptionType: plan },
          identity: {},
        }),
        configDir: () => accountDir(`side-${plan}`),
      });
      sides[plan] = (
        await backend.health(accountRef(accountDir(`side-${plan}-vault`)))
      ).identity?.side;
    }
    expect(sides).toEqual({ team: "work", enterprise: "work", max: "personal", pro: "personal" });
  });
});
