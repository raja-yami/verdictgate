import { init, template } from "./adapters";
import { config } from "./config";
import { git, changes } from "./git/diff-reader";
import { execute } from "./gate";
import { hookChanged } from "./adapters/hook-installer";
import { receipt } from "./reporter/receipt";
import { registry } from "./scanner/registry";
declare const __VERSION__: string;
import { scan } from "./scanner";
import { terminal } from "./reporter/terminal-reporter";
import { json } from "./reporter/json-reporter";
import type { Receipt, ExitCode } from "./types";

const [command, ...args] = process.argv.slice(2);
const flags = new Set(args);
const mode = flags.has("--fast")
  ? "fast"
  : flags.has("--no-exec")
    ? "no-exec"
    : "full";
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
      "verdictgate " +
        __VERSION__ +
        "\n  check [--json] [--fast | --no-exec] [--strict]\n  init [--all | --skill --agents-md --cursor] [--hook]",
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
    process.stdout.write(init(flags).join("\n") + "\n");

    return;
  }
  const { sets, skipped, changed } = changes(template("agents-snippet.md"));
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
  if (hookChanged(template("pre-commit.sh")))
    findings.push({
      file: ".git/hooks/pre-commit",
      line: 1,
      rule: "VERDICTGATE_TAMPERED",
      severity: registry.VERDICTGATE_TAMPERED.severity,
    });
  const gates = fast || unsafe ? [] : await execute(settings, changed);
  const missing =
    changed &&
    !fast &&
    !unsafe &&
    !gates.some(
      (g) => g.name.includes("test") || g.error?.startsWith("INFRA:"),
    );
  const note =
    [
      unsafe
        ? "Changed config ignored. Execution skipped."
        : fast
          ? "Static scan only"
          : missing
            ? "No test command detected"
            : null,
      skipped.length
        ? "Skipped oversized/binary or scan limit (" +
          skipped.length +
          "): " +
          skipped[0]
        : null,
    ]
      .filter(Boolean)
      .join(". ") || undefined;
  report(
    receipt(
      mode,
      findings,
      gates,
      flags.has("--strict"),
      note,
      Number(missing) + skipped.length,
    ),
  );
}
main().catch((e) =>
  report(receipt(mode, [], [], false, String(e.message), 0, true)),
);
