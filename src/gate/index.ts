import {contained} from "./path";
import { existsSync, realpathSync, statSync } from "node:fs";

import { detect } from "./stack-detector";
import { GatePreflightError, run } from "./runner";
import { isInfraGate } from "./failure";
import { matchGlob } from "../scanner/glob";
import { normalizePackage } from "../git/packages";
import type { Config, GateResult } from "../types";

function resolveSafeCwd(repoRoot: string, rawCwd?: string): string {
  const base = realpathSync(repoRoot);
  const rel = rawCwd?.trim() || ".";
  let target: string;
  try {
    target = contained(base, base, rel);
  } catch (e) {
    const msg = String(e instanceof Error ? e.message : e);
    if (msg.startsWith("Parent path must be a directory:")) {
      throw Error("INFRA: " + msg);
    }
    throw e;
  }
  if (!existsSync(target)) {
    throw Error("INFRA: Gate cwd not found: " + rel);
  }
  if (!statSync(target).isDirectory()) {
    throw Error("INFRA: Gate cwd is not a directory: " + rel);
  }
  return realpathSync(target);
}

function isGateExcludedByPaths(
  gate: { paths?: string[] },
  changedFiles: string[],
): boolean {
  return Boolean(
    gate.paths &&
      gate.paths.length > 0 &&
      changedFiles.length > 0 &&
      !changedFiles.some((f) => gate.paths!.some((p) => matchGlob(p, f))),
  );
}

export function excludedGatesByPath(
  config: Config,
  changedFiles: string[],
): Map<string, string> {
  const excluded = new Map<string, string>();
  if (!config.gates || !config.gates.length || !changedFiles.length)
    return excluded;
  for (const gate of config.gates) {
    if (isGateExcludedByPaths(gate, changedFiles)) {
      excluded.set(
        gate.name.trim(),
        `outside active paths filter (${gate.paths!.join(", ")})`,
      );
    }
  }
  return excluded;
}

export async function execute(
  config: Config,
  changed: boolean,
  strict = false,
  changedFiles: string[] = [],
  repoRoot = process.cwd(),
  opts?: { snapshotMode?: boolean; allowRetries?: boolean },
) {
  const effectiveRetries = opts?.allowRetries ? (config.retries ?? 0) : 0;
  const results: GateResult[] = [];
  if (config.gates && config.gates.length > 0) {
    for (const gate of config.gates) {
      if (isGateExcludedByPaths(gate, changedFiles)) {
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
          failureKind: "spawn_error",
          attempts: 0,
          exitCodeSigned: null,
          exitCodeLabel: null,
          signal: null,
          infraFailure: true,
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
            cwd: resolvedCwd,repoRoot,
            packages,
            reportFormat: gate.reportFormat,
            reportPath: gate.reportPath,
            snapshotMode: opts?.snapshotMode,
            retries: effectiveRetries,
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
          error: "INFRA: " + String(e instanceof GatePreflightError ? e.cause : e),
          failureKind: e instanceof GatePreflightError ? "spawn_error" : "crash",
          attempts: e instanceof GatePreflightError ? 0 : 1,
          exitCodeSigned: null,
          exitCodeLabel: null,
          signal: null,
          infraFailure: true,
        });
      }
      const last = results.at(-1);
      if (last && isInfraGate(last)) break;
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
          {
            packages: ["root"],
            snapshotMode: opts?.snapshotMode,
            retries: effectiveRetries,
          },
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
        error: "INFRA: " + String(e instanceof GatePreflightError ? e.cause : e),
        failureKind: e instanceof GatePreflightError ? "spawn_error" : "crash",
        attempts: e instanceof GatePreflightError ? 0 : 1,
        exitCodeSigned: null,
        exitCodeLabel: null,
        signal: null,
        infraFailure: true,
      });
    }
    const last = results.at(-1);
    if (last && isInfraGate(last)) break;
  }
  return results;
}
