import { init, template } from "./adapters";
import { config } from "./config";
import { git, changes } from "./git/diff-reader";
import { execute } from "./gate";
import { scan, source } from "./scanner";
import { terminal } from "./reporter/terminal-reporter";
import { json } from "./reporter/json-reporter";
import type { Receipt, ExitCode } from "./types";

const [command, ...args] = process.argv.slice(2);
const flags = new Set(args);
const fast = flags.has("--fast") || flags.has("--no-exec");
function report(receipt: Receipt) {
  const exit: ExitCode =
    receipt.status === "ERROR" ? 2 : receipt.status === "BLOCKED" ? 1 : 0;
  process.exitCode = exit;
  console.log(flags.has("--json") ? json(receipt) : terminal(receipt));
}
async function main() {
  if (!command || command === "--help" || flags.has("--help")) {
    console.log(
      "verdictgate 0.1.0\n  check [--json] [--fast | --no-exec] [--strict]\n  init [--all | --skill --agents-md --cursor] [--hook]",
    );
    return;
  }
  const valid =
    command === "check"
      ? ["--json", "--strict", "--fast", "--no-exec"]
      : ["--all", "--hook", "--skill", "--agents-md", "--cursor"];
  if (
    !["init", "check"].includes(command) ||
    args.some((a) => !valid.includes(a))
  )
    throw Error("Invalid arguments. See --help");
  process.chdir(git("rev-parse", "--show-toplevel").trimEnd());
  if (command === "init") {
    init(flags);
    console.log("Installed verdictgate adapters");
    return;
  }
  const sets = changes();
  const unsafe = sets.some((rows) =>
    rows.some((r) => r.file === ".verdictgate.json"),
  );
  const settings = unsafe ? { allowlist: [], timeoutMs: 60000 } : config();
  const findings = sets.flatMap((rows) => {
    const fresh = new Set<string>();
    for (const [file, name] of [
      [".agents/skills/verdictgate/SKILL.md", "SKILL.md"],
      [".cursor/rules/verdictgate.mdc", "cursor-rule.mdc"],
    ]) {
      const lines = rows.filter((r) => r.file === file);
      if (
        lines.length &&
        lines.every((r, i) => r.added && r.line === i + 1) &&
        lines
          .map((r) => r.text)
          .join("\n")
          .trimEnd() === template(name).trimEnd()
      )
        fresh.add(file);
    }
    return scan(
      rows.filter((r) => !fresh.has(r.file)),
      settings.allowlist,
    );
  });
  const changed = sets.some((rows) => rows.some((r) => source.test(r.file)));
  const gates = fast || unsafe ? [] : await execute(settings, changed);
  const missing =
    changed && !fast && !unsafe && !gates.some((g) => g.name.includes("test"));
  const note = unsafe
    ? "Changed config ignored. Execution skipped."
    : fast
      ? "Static scan only"
      : missing
        ? "No test command detected"
        : undefined;
  const warn = missing || findings.length > 0;
  const block =
    gates.some((g) => g.error) ||
    findings.some(
      (f) => !["TODO_ADDED", "CONSOLE_DEBUG_LEFT"].includes(f.rule),
    ) ||
    (warn && flags.has("--strict"));
  report({
    status: block ? "BLOCKED" : warn ? "WARN" : "PASS",
    findings,
    gates,
    note,
  });
}
main().catch((e) =>
  report({
    status: "ERROR",
    findings: [],
    gates: [],
    note: String(e.message).slice(0, 160),
  }),
);
