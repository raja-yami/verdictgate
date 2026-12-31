import type { FailedTestDetail } from "../../types";

export type ParsedTestReport = {
  suitesDetected: number;
  testsRan: number;
  testsPassed: number;
  testsFailed: number;
  testsSkipped: number;
  testsDeselected?: number;
  expectedFailures: number;
  executedTestIds: string[];
  failedTestIds: string[];
  errorTestIds: string[];
  failedTestDetails: FailedTestDetail[];
  failureIdConfidence: "high" | "medium" | "low";
  emptySuite: boolean;
  metricStatus: "complete" | "partial" | "unknown";
};
