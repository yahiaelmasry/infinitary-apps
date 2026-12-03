/**
 * A scripted stand-in for the Antigravity program's two one-off commands the
 * app runs (INF-3776's approved plan: "test against a scripted stand-in",
 * never a real Google sign-in): its own sign-in (`agy acp --login`) and its
 * print-mode usage report (`agy -p /usage --output-format json`). It plays
 * one scenario - what it prints, whether it waits for a pasted code on its
 * stdin, whether it hangs, and how it exits - and logs what it was started
 * with, one JSON line: its arguments, the environment switches it was given
 * and any code it read. Given a scenario for the program's mode for other
 * apps (`acp`), a plain `agy acp`, such as the sign-in check, is played by
 * `tests/helpers/agyStandIn.ts` with that scenario, logging to the same log.
 *
 *   node tests/helpers/agyCommandStandIn.ts <scenario.json> <log.jsonl> <agy arguments...>
 *
 * A computer's `agy` can be a two-line shell script that runs it, so the
 * app finds it where the program installs itself (`agyHome` in `tests/e2e/agyStandIn.ts`).
 */

import { spawn } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { AgyScenario } from "./agyStandIn";

/** What one command does. */
export type AgyCommandPlay = {
  /** What it prints on stdout, as it runs. */
  stdout?: string;
  /** What it prints on stderr. */
  stderr?: string;
  /** Waits for one line on stdin (a pasted code) before it exits. */
  readCode?: boolean;
  /** Never exits on its own; only a stop ends it. */
  hang?: boolean;
  /**
   * Starts a program of its own that keeps its output open after it stops,
   * as a helper the program left running would; logs that program's pid.
   */
  holdOutput?: boolean;
  exit?: number;
};

/**
 * The sign-in (`acp --login`) and the print-mode report (`-p ...`), each its
 * own play, and any other `acp` run, played over the protocol.
 */
export type AgyCommandScenario = {
  login?: AgyCommandPlay;
  print?: AgyCommandPlay;
  acp?: AgyScenario;
};

const [scenarioPath, logPath, ...args] = process.argv.slice(2);
if (!scenarioPath || !logPath) throw new Error("usage: agyCommandStandIn <scenario> <log> ...");
const scenarios = JSON.parse(readFileSync(scenarioPath, "utf8")) as AgyCommandScenario;

const log = (entry: Record<string, unknown>) =>
  appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
/** What it was started with: its arguments and the environment switches it was given. */
function logStart(): void {
  log({
    args,
    env: {
      AGY_CLI_DISABLE_AUTO_UPDATE: process.env.AGY_CLI_DISABLE_AUTO_UPDATE ?? null,
      AGY_CLI_HIDE_ACCOUNT_INFO: process.env.AGY_CLI_HIDE_ACCOUNT_INFO ?? null,
    },
  });
}

if (args[0] === "acp" && !args.includes("--login") && scenarios.acp) {
  logStart();
  const acpPath = `${scenarioPath}.acp.json`;
  writeFileSync(acpPath, JSON.stringify(scenarios.acp));
  const child = spawn(
    process.execPath,
    [join(import.meta.dirname, "agyStandIn.ts"), acpPath, logPath, ...args.slice(1)],
    { stdio: "inherit" },
  );
  process.on("SIGTERM", () => child.kill("SIGTERM"));
  child.once("exit", (code) => process.exit(code ?? 143));
} else {
  playCommand();
}

function playCommand(): void {
  const scenario: AgyCommandPlay = (args[0] === "acp" && args.includes("--login")
    ? scenarios.login
    : undefined) ??
    (args[0] === "-p" || args[0] === "--print" ? scenarios.print : undefined) ?? {
      stderr: `unknown command: ${args.join(" ")}\n`,
      exit: 2,
    };

  // The stop is heard before the first line is logged, so that line is the
  // signal a test waits for before it stops the program.
  process.on("SIGTERM", () => {
    log({ stopped: true });
    process.exit(143);
  });
  logStart();

  if (scenario.holdOutput) {
    const helper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], {
      stdio: ["ignore", "inherit", "ignore"],
    });
    log({ helper: helper.pid });
  }
  if (scenario.stdout) process.stdout.write(scenario.stdout);
  if (scenario.stderr) process.stderr.write(scenario.stderr);

  if (scenario.readCode) {
    const lines = createInterface({ input: process.stdin });
    lines.once("line", (code) => {
      log({ code });
      lines.close();
      process.exit(scenario.exit ?? 0);
    });
  } else if (scenario.hang) {
    setInterval(() => {}, 60_000);
  } else {
    process.exit(scenario.exit ?? 0);
  }
}
