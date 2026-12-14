import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { LOAD_COMMAND } from "../src/shared/load.ts";
import { needsMac } from "../tests/lint/e2eMacTag.ts";
import { named as namedJourneys } from "./affected-journeys.ts";
import { journeyRunNeeds, LOCAL_JOURNEY_WORKERS, passHold } from "./heavy-run-place.ts";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));

// Avoid `pnpm build` inside the hold: without a controlling terminal (such as a
// detached session), pnpm starts its child in a new process group, outside this
// hold's group, hiding build memory from the line and putting it out of cancel's reach.
function buildInHold(hold: string): number {
  const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")) as {
    scripts?: { prebuild?: string };
  };
  const prebuild = pkg.scripts?.prebuild;
  if (!prebuild) throw new Error("package.json is missing scripts.prebuild.");
  const path = [dirname(process.execPath), join(REPO_ROOT, "node_modules", ".bin"), process.env.PATH]
    .filter(Boolean)
    .join(delimiter);
  const env = { ...process.env, ...passHold(hold), PATH: path };
  const pre = spawnSync("/bin/sh", ["-c", prebuild], { cwd: REPO_ROOT, stdio: "inherit", env });
  if (pre.status !== 0) return pre.status ?? 1;
  const built = spawnSync(process.execPath, [join(REPO_ROOT, "scripts", "build.ts")], {
    cwd: REPO_ROOT,
    stdio: "inherit",
    env,
  });
  return built.status ?? 1;
}

/** INF-2259: a selected native source check owns build through cleanup under
 * one declaration. No development-signing preparation or global CI-setting edit.
 * Rebuilding on every invocation conservatively follows all source/dependency changes.
 */
function main(): void {
  if (process.platform !== "darwin") throw new Error("Selected native proof needs a Mac.");
  const args = process.argv.slice(2);
  const at = args.indexOf("--base");
  const base = at < 0 ? "origin/main" : args[at + 1];
  const named = at < 0 ? args : [...args.slice(0, at), ...args.slice(at + 2)];
  const reasons = namedJourneys(named.join(" "));
  const files = [...reasons.keys()];
  if (!files.length || files.some((file) => !needsMac(readFileSync(file, "utf8"), file)))
    throw new Error("Name only explicit journey files holding Mac-required tests.");
  const hold = process.env.INFINITARY_LOAD_HOLD;
  if (!hold) {
    const needs = journeyRunNeeds(LOCAL_JOURNEY_WORKERS);
    const result = spawnSync(LOAD_COMMAND, ["run", "--processors", String(needs.processors), "--memory-mib", String(needs.memoryMib), "--", process.execPath, fileURLToPath(import.meta.url), ...args], { stdio: "inherit" });
    process.exitCode = result.status ?? 1;
    return;
  }
  const built = buildInHold(hold);
  if (built !== 0) { process.exitCode = built; return; }
  const run = spawnSync(process.execPath, [join(REPO_ROOT, "scripts", "journey-runs.ts"), "--base", base ?? "origin/main", "--files", files.join(" "), "--alone-tag", "@mac-only", "--", "--grep", "@mac-only", "--workers", String(LOCAL_JOURNEY_WORKERS)], {
    cwd: REPO_ROOT,
    stdio: "inherit",
    env: { ...process.env, INFINITARY_SELECTED_MAC: "1" },
  });
  process.exitCode = run.status ?? 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
