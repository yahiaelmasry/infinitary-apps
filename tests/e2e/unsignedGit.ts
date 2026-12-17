/**
 * Git config overrides that keep every e2e journey's throwaway repository from
 * signing commits or tags, whatever global or system git signing settings the
 * computer carries (such as 1Password SSH signing).
 *
 * `tag.forceSignAnnotated` is turned off alongside `tag.gpgsign` because git
 * still invokes the signing program on `git tag -m` when global config sets
 * `tag.forceSignAnnotated=true` even with `tag.gpgsign=false`.
 *
 * Passed through `GIT_CONFIG_COUNT` rather than `GIT_CONFIG_GLOBAL=/dev/null`
 * or `GIT_CONFIG_PARAMETERS`: `GIT_CONFIG_GLOBAL` stays available for journeys
 * that seed a throwaway `.gitconfig` (`url.*.insteadOf`, `user.name`), while
 * `GIT_CONFIG_PARAMETERS` is stripped by `leaveRunnerSession` and overwritten
 * by `src/core/workspace/git.ts`. `GIT_CONFIG_COUNT` overrides system, global,
 * local and worktree configs, survives `hostEnv()`, and still allows an
 * explicit `-c commit.gpgsign=true` on a command line to win.
 */
export const UNSIGNED_GIT_CONFIG: ReadonlyArray<readonly [key: string, value: string]> = [
  ["commit.gpgsign", "false"],
  ["tag.gpgsign", "false"],
  ["tag.forceSignAnnotated", "false"],
];

const UNSIGNED_GIT_KEYS = new Set(UNSIGNED_GIT_CONFIG.map(([key]) => key.toLowerCase()));
const GIT_CONFIG_KEY_VAR = /^GIT_CONFIG_KEY_(\d+)$/;
const GIT_CONFIG_ENTRY_VAR = /^GIT_CONFIG_(?:KEY|VALUE)_(\d+)$/;

function readPreservedEntries(env: NodeJS.ProcessEnv): Array<readonly [string, string]> {
  const raw = env.GIT_CONFIG_COUNT?.trim();
  if (!raw || !/^\d+$/.test(raw)) return [];
  const count = Number(raw);
  if (!Number.isSafeInteger(count) || count === 0) return [];
  // Collect present indices below count so sparse huge indices stay O(env keys).
  const indices: number[] = [];
  for (const name of Object.keys(env)) {
    const match = GIT_CONFIG_KEY_VAR.exec(name);
    if (!match) continue;
    const index = Number(match[1]);
    if (index < count) indices.push(index);
  }
  indices.sort((a, b) => a - b);
  const entries: Array<readonly [string, string]> = [];
  for (const index of indices) {
    const key = env[`GIT_CONFIG_KEY_${index}`];
    const value = env[`GIT_CONFIG_VALUE_${index}`];
    if (!key || typeof value !== "string") continue;
    if (UNSIGNED_GIT_KEYS.has(key.toLowerCase())) continue;
    entries.push([key, value]);
  }
  return entries;
}

/**
 * Returns a copy of `env` with `UNSIGNED_GIT_CONFIG` encoded via
 * `GIT_CONFIG_COUNT`, preserving any other valid `GIT_CONFIG_COUNT` entries
 * and removing stale `GIT_CONFIG_KEY_*` / `GIT_CONFIG_VALUE_*` indices.
 * Idempotent across repeated calls.
 */
export function withUnsignedGit(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const entries = [...readPreservedEntries(env), ...UNSIGNED_GIT_CONFIG];
  const next: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (name === "GIT_CONFIG_COUNT" || GIT_CONFIG_ENTRY_VAR.test(name)) continue;
    next[name] = value;
  }
  next.GIT_CONFIG_COUNT = String(entries.length);
  for (const [index, [key, value]] of entries.entries()) {
    next[`GIT_CONFIG_KEY_${index}`] = key;
    next[`GIT_CONFIG_VALUE_${index}`] = value;
  }
  return next;
}

/**
 * Applies `withUnsignedGit` to `env` in place. Called by the e2e global setup
 * before Playwright starts workers so every spec's throwaway repo commands
 * inherit unsigned git settings.
 */
export function disableGitSigning(env: NodeJS.ProcessEnv = process.env): void {
  const next = withUnsignedGit(env);
  for (const name of Object.keys(env)) {
    if (GIT_CONFIG_ENTRY_VAR.test(name) && !(name in next)) delete env[name];
  }
  for (const [name, value] of Object.entries(next)) {
    if (name === "GIT_CONFIG_COUNT" || GIT_CONFIG_ENTRY_VAR.test(name)) {
      env[name] = value;
    }
  }
}
