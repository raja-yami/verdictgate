import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const cli = resolve("dist/cli.js");

export function fixture(files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "vg-paket3-"));
  const cwd = join(root, "repo");
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" });
  execFileSync("git", ["init", "-q", cwd]);
  const write = (file: string, text: string) =>
    writeFileSync(join(cwd, file), text);
  write("README.md", "Fixture\n");
  for (const [file, text] of Object.entries(files)) write(file, text);
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-qm", "fixture");
  const invoke = (...args: string[]) =>
    spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
  return {
    root,
    cwd,
    write,
    invoke,
    check: (...args: string[]) => invoke("check", "--json", ...args),
    close: () => rmSync(root, { recursive: true, force: true }),
  };
}
