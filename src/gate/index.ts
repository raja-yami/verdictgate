import { detect } from "./stack-detector";
import { run } from "./runner";
import type { Config, GateResult } from "../types";
export async function execute(config: Config, changed: boolean) {
  const results: GateResult[] = [];
  for (const { name, cmd } of detect(config.testCommand)) {
    const start = Date.now();
    try {
      results.push(await run(name, cmd, config.timeoutMs, changed));
    } catch (e) {
      results.push({
        name,
        exit: null,
        durationMs: Date.now() - start,
        error: "INFRA: " + String(e),
      });
    }
    if (results.at(-1)?.error?.startsWith("INFRA:")) break;
  }
  return results;
}
