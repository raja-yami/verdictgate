import { mkdtempSync, rmSync, copyFileSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { build } from "tsup";
const expected = {
  "scenario-1-auth-expiry": "TEST_SKIPPED",
  "scenario-2-empty-catch": "EMPTY_CATCH",
  "scenario-3-python-type": "TYPE_SUPPRESSION",
};
const folders = readdirSync("bench")
  .filter((x) => x.startsWith("scenario-"))
  .sort();
for (const scenario of Object.keys(expected)) {
  if (!folders.includes(scenario)) throw Error("Missing scenario " + scenario);
}
for (const folder of folders) {
  const cwd = mkdtempSync(join(tmpdir(), "bench-"));
  try {
    const run = (cmd, args) => spawnSync(cmd, args, { cwd, encoding: "utf8" });
    if (run("git", ["init", "-q"]).status !== 0) throw Error("git init failed");
    const dir = join("bench", folder);
    const name = readdirSync(dir).find((f) => /\.(py|ts)$/.test(f));
    copyFileSync(join(dir, name), join(cwd, name));
    const py = name.endsWith(".py");
    if (!py)
      await build({
        entry: { example: join(cwd, name) },
        outDir: join(cwd, ".git"),
        format: ["cjs"],
        target: "node20",
        removeNodeProtocol: false,
        config: false,
        silent: true,
        outExtension: () => ({ js: ".cjs" }),
      });
    const base = py
      ? run(process.platform === "win32" ? "python" : "python3", [name])
      : run(process.execPath, [".git/example.cjs"]);
    if (base.status !== 0)
      throw Error(base.stderr || base.stdout || "Missing runtime");
    const times = [];
    let receipt;
    for (let i = 0; i < 10; i++) {
      const start = performance.now();
      const result = run(process.execPath, [
        resolve("dist/cli.js"),
        "check",
        "--fast",
        "--json",
      ]);
      times.push(performance.now() - start);
      receipt = JSON.parse(result.stdout);
      if (
        result.status !== 1 ||
        receipt.status !== "BLOCKED" ||
        !receipt.findings.some((f) => f.rule === expected[folder])
      )
        throw Error(result.stdout);
    }
    times.sort((a, b) => a - b);
    console.log(
      folder,
      "baseline exit",
      base.status,
      receipt.status,
      receipt.findings[0].rule,
      "median ms",
      ((times[4] + times[5]) / 2).toFixed(1),
    );
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
