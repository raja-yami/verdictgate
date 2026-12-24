import { stripVTControlCharacters } from "node:util";
import { redact } from "../../reporter/redact";
import type { FailedTestDetail } from "../../types";

const HEADER_RE =
  /^(?:failing tests:?|failures|summary of all failing tests|short test summary info|errors|failed tests:?)$/i;

const MODULE_ERROR_RE =
  /\b(ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|Cannot find module|ImportError|ModuleNotFoundError|SyntaxError|ERROR collecting)\b/;

type RawEntry = {
  name: string;
  file?: string;
  line?: number;
  suite?: string;
  reason?: string;
  isError?: boolean;
  confidence: "high" | "medium";
};

function cleanNodeName(raw: string): string {
  return raw
    .replace(/\s+\(\d+(?:\.\d+)?\s*(?:ms|s)\)\s*$/i, "")
    .replace(/\s+#\s*(?:SKIP|TODO|time=\S+).*$/i, "")
    .trim();
}

export function disambiguateEntries(entries: RawEntry[]): {
  failedTestIds: string[];
  errorTestIds: string[];
  failedTestDetails: FailedTestDetail[];
} {
  const nameCounts = new Map<string, number>();
  for (const e of entries) {
    nameCounts.set(e.name, (nameCounts.get(e.name) ?? 0) + 1);
  }
  const seenIds = new Set<string>();
  const failedTestIds: string[] = [];
  const errorTestIds: string[] = [];
  const failedTestDetails: FailedTestDetail[] = [];

  for (const e of entries) {
    const dup = (nameCounts.get(e.name) ?? 0) > 1;
    let id = e.name;
    if (dup) {
      if (e.file) id = `${e.file}::${e.name}`;
      else if (e.suite) id = `${e.suite}::${e.name}`;
      else id = `${e.name}#${seenIds.size + 1}`;
    }
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    if (e.isError) errorTestIds.push(id);
    else failedTestIds.push(id);
    failedTestDetails.push({
      id,
      name: e.name,
      ...(e.suite ? { suite: e.suite } : {}),
      ...(e.file ? { file: e.file } : {}),
      ...(e.line !== undefined ? { line: e.line } : {}),
      ...(e.reason ? { reason: e.reason.slice(0, 200) } : {}),
    });
  }
  return { failedTestIds, errorTestIds, failedTestDetails };
}

export function extractFailures(rawLog: string): {
  failedTestIds: string[];
  errorTestIds: string[];
  failedTestDetails: FailedTestDetail[];
  failureIdConfidence: "high" | "medium" | "low";
} {
  const text = redact(stripVTControlCharacters(rawLog));
  const lines = text.split(/\r?\n/);
  const entries: RawEntry[] = [];
  const byName = new Map<string, RawEntry>();
  let pendingLoc: { file: string; line?: number } | undefined;
  let lastEntry: RawEntry | undefined;
  let inFailingSection = false;
  let sawModuleError = false;
  let moduleErrorLine: string | undefined;

  const addOrMerge = (entry: RawEntry) => {
    const key = `${entry.file ?? ""}\0${entry.name}`;
    if (byName.has(key)) {
      const existing = byName.get(key)!;
      if (!existing.file && entry.file) existing.file = entry.file;
      if (existing.line === undefined && entry.line !== undefined)
        existing.line = entry.line;
      if (!existing.reason && entry.reason) existing.reason = entry.reason;
      lastEntry = existing;
      return;
    }
    // If an entry with the same name exists without file info and this one has file info, merge it
    const bareKey = `\0${entry.name}`;
    if (entry.file && byName.has(bareKey)) {
      const bare = byName.get(bareKey)!;
      byName.delete(bareKey);
      bare.file = entry.file;
      if (entry.line !== undefined) bare.line = entry.line;
      if (!bare.reason && entry.reason) bare.reason = entry.reason;
      byName.set(key, bare);
      lastEntry = bare;
      return;
    }
    byName.set(key, entry);
    entries.push(entry);
    lastEntry = entry;
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      pendingLoc = undefined;
      continue;
    }

    // Track `test at <file>:<line>(:<col>)?` from node:test spec output
    const locMatch = /^test at\s+(.+?):(\d+)(?::\d+)?$/.exec(line);
    if (locMatch) {
      pendingLoc = {
        file: locMatch[1].replaceAll("\\", "/"),
        line: Number(locMatch[2]),
      };
      continue;
    }

    // Detect summary section headers and skip them as test IDs
    const strippedHeader = line.replace(/^[✖×ℹ#=\s-]+/, "").replace(/[=\s-]+$/, "");
    if (HEADER_RE.test(strippedHeader)) {
      if (/failing tests/i.test(strippedHeader)) inFailingSection = true;
      continue;
    }

    // Track module-load / collection errors
    if (MODULE_ERROR_RE.test(line)) {
      sawModuleError = true;
      if (!moduleErrorLine) moduleErrorLine = line;
      const collect = /^ERROR collecting\s+(\S+)/.exec(line);
      if (collect) {
        addOrMerge({
          name: `collection error: ${collect[1]}`,
          file: collect[1].replaceAll("\\", "/"),
          reason: line,
          isError: true,
          confidence: "high",
        });
        continue;
      }
      if (lastEntry && !lastEntry.reason) {
        lastEntry.reason = line;
      }
      continue;
    }

    // unittest: FAIL: test_name (Class) / ERROR: test_name (Class)
    const unitFail = /^(FAIL|ERROR):\s+([^\s(]+)(?:\s+\(([^)]+)\))?/.exec(line);
    if (unitFail) {
      addOrMerge({
        name: unitFail[2],
        suite: unitFail[3],
        isError: unitFail[1] === "ERROR",
        confidence: "high",
      });
      pendingLoc = undefined;
      continue;
    }

    // pytest: FAILED path/to/test.py::TestCls::test_name - reason
    const pytestFail = /^(FAILED|ERROR)\s+(\S+::\S+)(?:\s+-\s+(.*))?$/.exec(line);
    if (pytestFail) {
      const nodeId = pytestFail[2];
      const filePart = nodeId.split("::")[0]?.replaceAll("\\", "/");
      addOrMerge({
        name: nodeId,
        file: filePart,
        reason: pytestFail[3],
        isError: pytestFail[1] === "ERROR",
        confidence: "high",
      });
      pendingLoc = undefined;
      continue;
    }

    // node:test / vitest / mocha: ✖ or × <full test name> (duration)
    const crossMatch = /^[✖×]\s+(.+)$/.exec(line);
    if (crossMatch) {
      const name = cleanNodeName(crossMatch[1]);
      if (name && !HEADER_RE.test(name)) {
        // Check if this is a rollup file line without test name when we already have specific tests inside failing section
        if (!inFailingSection || pendingLoc || !/\.[cm]?[jt]sx?$/i.test(name)) {
          addOrMerge({
            name,
            file: pendingLoc?.file,
            line: pendingLoc?.line,
            confidence: "high",
          });
        } else if (/\.[cm]?[jt]sx?$/i.test(name)) {
          // Record file-level failure if no leaf test yet or as module failure
          addOrMerge({
            name,
            file: name.replaceAll("\\", "/"),
            confidence: "medium",
          });
        }
      }
      pendingLoc = undefined;
      continue;
    }

    // jest: ● Suite › test name
    const jestMatch = /^●\s+(.+)$/.exec(line);
    if (jestMatch) {
      const name = jestMatch[1].trim();
      if (name && !HEADER_RE.test(name)) {
        addOrMerge({ name, confidence: "high" });
      }
      continue;
    }

    // TAP: not ok N - name
    const tapMatch = /^not ok\s+\d+\s+-\s+(.+)$/.exec(line);
    if (tapMatch) {
      const name = cleanNodeName(tapMatch[1]);
      if (name && !HEADER_RE.test(name)) {
        addOrMerge({ name, confidence: "high" });
      }
      continue;
    }

    // Jest/Vitest file failure: FAIL path/to/file.test.ts
    const fileFail = /^FAIL\s+(\S+\.[cm]?[jt]sx?(?:\s+.*)?)$/.exec(line);
    if (fileFail) {
      const file = fileFail[1].trim().split(/\s+/)[0].replaceAll("\\", "/");
      addOrMerge({
        name: file,
        file,
        confidence: "medium",
      });
      continue;
    }

    // Attach assertion message to the most recent failure entry if empty
    if (
      lastEntry &&
      !lastEntry.reason &&
      /^(?:AssertionError|Error:|TypeError:|ReferenceError:|Expected\b)/i.test(
        line,
      )
    ) {
      lastEntry.reason = line;
    }
  }

  // If duplicate names were recorded from node:test inline (without file) AND failing tests (with file),
  // collapse the bare entry if a located entry exists for the same name? Already handled in addOrMerge.
  // Also, if module load error occurred and no entries matched, emit an explicit module-load failure entry.
  if (entries.length === 0 && sawModuleError) {
    entries.push({
      name: "module_load_error",
      reason: moduleErrorLine,
      isError: true,
      confidence: "medium",
    });
  }

  // Remove spurious file-level duplicate if a real test entry points to that exact file
  const filesWithTests = new Set(
    entries.filter((e) => e.file && e.name !== e.file).map((e) => e.file!),
  );
  const filtered = entries.filter(
    (e) => !(e.name === e.file && filesWithTests.has(e.file)),
  );

  // Also avoid keeping an entry whose name is just a file suffix (e.g. "boundary.test.mjs")
  // when a real node:test failure was captured with `test at boundary.test.mjs:...`
  const fileSuffixes = new Set(
    [...filesWithTests].map((f) => f.split("/").pop() ?? f),
  );
  const finalEntries = filtered.filter((e) => {
    if (e.file) return true;
    return !fileSuffixes.has(e.name);
  });

  const { failedTestIds, errorTestIds, failedTestDetails } =
    disambiguateEntries(finalEntries);
  const failureIdConfidence: "high" | "medium" | "low" =
    finalEntries.length === 0
      ? "low"
      : finalEntries.some((e) => e.confidence === "high")
        ? "high"
        : "medium";

  return {
    failedTestIds,
    errorTestIds,
    failedTestDetails,
    failureIdConfidence,
  };
}
