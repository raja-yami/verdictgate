import { detect } from "./stack-detector";
import { run } from "./runner";
import type { Config, GateResult } from "../types";
export async function execute(config: Config, changed: boolean) {
  const results: GateResult[] = [];
  for (const { name, cmd } of detect(config.testCommand)) {
    results.push(await run(name, cmd, config.timeoutMs, changed));
  }
  return results;
}
