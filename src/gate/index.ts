import { existsSync, realpathSync } from "node:fs";
import { relative, resolve } from "node:path";
import { detect } from "./stack-detector";
import { run } from "./runner";
import { matchGlob } from "../scanner/glob";
import { normalizePackage } from "../git/packages";
import type { Config, GateResult } from "../types";

function resolveSafeCwd(repoRoot: string, rawCwd?: string): string {
  const base = realpathSync(repoRoot);
  const rel = rawCwd?.trim() || ".";
  const target = resolve(base, rel);
  if (!existsSync(target)) {
    throw Error("INFRA: Gate cwd not found: " + rel);
  }
  const realTarget = realpathSync(target);
  const diff = relative(base, realTarget);
  if (diff.startsWith("..") || /^([a-zA-Z]:|\/)/.test(diff)) {
    throw Error("Gate cwd escapes repository root: " + rel);
  }
  return realTarget;
}

export async function execute(
  config: Config,
  changed: boolean,
  strict = false,
  changedFiles: string[] = [],
  repoRoot = process.cwd(),
) {
  const results: GateResult[] = [];
  if (config.gates && config.gates.length > 0) {
    for (const gate of config.gates) {
      if (
        gate.paths &&
        gate.paths.length > 0 &&
        changedFiles.length > 0 &&
        !changedFiles.some((f) => gate.paths!.some((p) => matchGlob(p, f)))
      ) {
        continue;
      }
      const cwdLabel = gate.cwd?.trim() || ".";
      const packages = gate.packages?.length
        ? gate.packages
        : [normalizePackage(cwdLabel)];
      const start = Date.now();
      let resolvedCwd: string;
      try {
        resolvedCwd = resolveSafeCwd(repoRoot, cwdLabel);
      } catch (e) {
        const msg = String(e instanceof Error ? e.message : e);
        if (!msg.startsWith("INFRA:")) throw e;
        results.push({
          name: gate.name,
          cmd: gate.cmd,
          category: gate.category,
          cwd: cwdLabel,
          packages,
          exit: null,
          durationMs: Date.now() - start,
          error: msg,
        });
        break;
      }
      try {
        const res = await run(
          gate.name,
          gate.cmd,
          config.timeoutMs,
          changed,
          strict,
          gate.category,
          undefined,
          {
            cwd: resolvedCwd,
            packages,
            reportFormat: gate.reportFormat,
            reportPath: gate.reportPath,
          },
        );
        results.push({
          cmd: gate.cmd,
          category: gate.category,
          cwd: cwdLabel,
          packages,
          ...res,
        });
      } catch (e) {
        results.push({
          name: gate.name,
          cmd: gate.cmd,
          category: gate.category,
          cwd: cwdLabel,
          packages,
          exit: null,
          durationMs: Date.now() - start,
          error: "INFRA: " + String(e),
        });
      }
      if (results.at(-1)?.error?.startsWith("INFRA:")) break;
    }
    return results;
  }

  for (const { name, cmd, category, directories, native } of detect(
    config.testCommand,
  )) {
    const start = Date.now();
    try {
      results.push({
        cmd,
        category,
        cwd: ".",
        packages: ["root"],
        directories,
        ...(await run(
          name,
          cmd,
          config.timeoutMs,
          changed,
          strict,
          category,
          native,
          { packages: ["root"] },
        )),
      });
    } catch (e) {
      results.push({
        name,
        cmd,
        category,
        cwd: ".",
        packages: ["root"],
        directories,
        exit: null,
        durationMs: Date.now() - start,
        error: "INFRA: " + String(e),
      });
    }
    if (results.at(-1)?.error?.startsWith("INFRA:")) break;
  }
  return results;
}
