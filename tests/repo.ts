import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { onTestFinished } from "vitest";

export function repo() {
  const root = mkdtempSync(join(tmpdir(), "vg audit ü "));
  onTestFinished(() =>
    rmSync(root, { recursive: true, force: true, maxRetries: 5 }),
  );
  const cwd = join(root, "repo");
  mkdirSync(cwd);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  const save = (file: string, body: string) =>
    writeFileSync(join(cwd, file), body);
  const commit = () => {
    git("add", ".");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.org",
      "commit",
      "-qm",
      "fixture",
    );
  };
  const cli = (...args: string[]) =>
    spawnSync(process.execPath, [resolve("dist/cli.js"), ...args], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, TEMP: root, TMP: root, TMPDIR: root },
    });
  const check = (...args: string[]) => {
    const r = cli("check", "--json", ...args);
    return { ...JSON.parse(r.stdout), exit: r.status };
  };
  return { root, cwd, git, save, commit, cli, check };
}
