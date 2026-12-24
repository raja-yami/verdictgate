import type { ReportFormat } from "../../types";
import { parseJunit } from "./junit";
import { parseTap } from "./tap";
import type { ParsedTestReport } from "./types";

export { parseJunit } from "./junit";
export { parseTap } from "./tap";
export { extractFailures } from "./text";
export type { ParsedTestReport } from "./types";

export function parseStructuredReport(
  format: ReportFormat,
  content: string,
): ParsedTestReport | undefined {
  if (format === "junit") return parseJunit(content);
  if (format === "tap") return parseTap(content);
  if (format === "auto") {
    return parseJunit(content) ?? parseTap(content);
  }
  return undefined;
}
