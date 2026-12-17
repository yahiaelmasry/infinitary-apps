import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { scratchDir } from "../../helpers/scratchDirs";

test("worker seed git commands run unsigned", () => {
  const repo = scratchDir("infinitary-unsigned-seed-");
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: "pipe" }).trim();
  git("init", "--quiet", "--initial-branch=main");
  expect(git("config", "--get", "commit.gpgsign")).toBe("false");
  expect(git("config", "--get", "tag.gpgsign")).toBe("false");
  expect(git("config", "--get", "tag.forceSignAnnotated")).toBe("false");
  git("commit", "--allow-empty", "-m", "worker seed commit");
  git("tag", "v-worker");
  git("tag", "-m", "worker annotated tag", "v-worker-ann");
});
