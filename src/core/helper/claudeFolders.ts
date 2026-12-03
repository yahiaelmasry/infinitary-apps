import { readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { CLAUDE_PROVIDER_ID } from "@shared/providers";
import { readOwnFolder } from "../claude/claudeAuth";

/**
 * The Claude Code folders this computer's Claude accounts sign in into
 * (docs/helper.md, "Its own sign-ins"), read from each account's record in
 * its vault directory under `dataDir`. A session opens before the accounts
 * load, so these read the records on disk, not the vault. An account with
 * no folder of its own, or no account at all, runs on the terminal's login.
 */
export function claudeFoldersHere(
  dataDir: string,
  terminal: () => string,
): { folderOf: (accountId: string) => string; all: () => string[] } {
  const accountsDir = join(dataDir, "accounts", CLAUDE_PROVIDER_ID);
  const folderOf = (accountId: string): string =>
    // An id that is not one name would read a record outside the vault.
    basename(accountId) === accountId && !accountId.startsWith(".")
      ? (readOwnFolder(join(accountsDir, accountId)) ?? terminal())
      : terminal();
  const all = (): string[] => {
    let ids: string[] = [];
    try {
      ids = readdirSync(accountsDir);
    } catch {
      // No Claude account here yet.
    }
    return [...new Set([terminal(), ...ids.map(folderOf)])];
  };
  return { folderOf, all };
}
