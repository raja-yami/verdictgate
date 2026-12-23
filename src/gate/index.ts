import { detect } from "./stack-detector";
import { run } from "./runner";
import type { Config, GateResult } from "../types";
export async function execute(
  config: Config,
  changed: boolean,
  strict = false,
) {
  const results: GateResult[] = [];
  for (const { name, cmd, category, directories, native } of detect(
    config.testCommand,
  )) {
    const start = Date.now();
    try {
      results.push({
        cmd,
        category,
        directories,
        ...(await run(
          name,
          cmd,
          config.timeoutMs,
          changed,
          strict,
          category,
          native,
        )),
      });
    } catch (e) {
      results.push({
        name,
        cmd,
        category,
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
