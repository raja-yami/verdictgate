import { redact } from "../../reporter/redact";
import type { FailedTestDetail } from "../../types";
import type { ParsedTestReport } from "./types";

const MAX_XML_BYTES = 16 * 1024 * 1024;

function decodeXmlEntities(s: string): string {
  return s.replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (m, ent: string) => {
      if (ent === "amp") return "&";
      if (ent === "lt") return "<";
      if (ent === "gt") return ">";
      if (ent === "quot") return '"';
      if (ent === "apos") return "'";
      if (ent.startsWith("#x")) {
        const cp = parseInt(ent.slice(2), 16);
        return Number.isFinite(cp) &&
          cp >= 0 &&
          cp <= 0x10ffff &&
          (cp < 0xd800 || cp > 0xdfff)
          ? String.fromCodePoint(cp)
          : m;
      }
      if (ent.startsWith("#")) {
        const cp = parseInt(ent.slice(1), 10);
        return Number.isFinite(cp) &&
          cp >= 0 &&
          cp <= 0x10ffff &&
          (cp < 0xd800 || cp > 0xdfff)
          ? String.fromCodePoint(cp)
          : m;
      }
      return m;
    },
  );
}

function parseAttrs(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  let i = 0;
  while (i < raw.length) {
    while (i < raw.length && /\s/.test(raw[i])) i++;
    const keyStart = i;
    while (i < raw.length && /[\w:.-]/.test(raw[i])) i++;
    const key = raw.slice(keyStart, i);
    if (!key) break;
    while (i < raw.length && /\s/.test(raw[i])) i++;
    if (raw[i] !== "=") continue;
    i++;
    while (i < raw.length && /\s/.test(raw[i])) i++;
    const quote = raw[i];
    if (quote !== '"' && quote !== "'") continue;
    i++;
    const valStart = i;
    while (i < raw.length && raw[i] !== quote) i++;
    attrs[key] = decodeXmlEntities(raw.slice(valStart, i));
    if (raw[i] === quote) i++;
  }
  return attrs;
}

export function looksLikeJunit(text: string): boolean {
  return /<\s*(?:testsuites|testsuite)\b/i.test(text);
}

export function parseJunit(xml: string): ParsedTestReport | undefined {
  if (!xml || xml.length > MAX_XML_BYTES || !looksLikeJunit(xml))
    return undefined;

  let i = 0;
  const len = xml.length;
  let suitesDetected = 0;
  const seenSuites = new Set<string>();
  const seenCaseKeys = new Map<string, number>();

  let currentSuiteName = "";
  let inSuite = false;
  let suiteHasCases = false;
  let suiteAttrCounts = { tests: 0, failures: 0, errors: 0, skipped: 0 };

  let currentCase: {
    name: string;
    classname?: string;
    file?: string;
    line?: number;
    status: "pass" | "fail" | "error" | "skip";
    reason?: string;
  } | null = null;

  let testsRan = 0;
  let testsPassed = 0;
  let testsFailed = 0;
  let testsSkipped = 0;
  const executedTestIds: string[] = [];
  const rawFailures: Array<{
    name: string;
    suite?: string;
    file?: string;
    line?: number;
    reason?: string;
    isError: boolean;
  }> = [];

  const flushCase = () => {
    if (!currentCase) return;
    suiteHasCases = true;
    const c = currentCase;
    currentCase = null;
    const baseName = c.name || "unnamed";
    const uniqueKey = `${c.file ?? ""}\0${c.classname ?? currentSuiteName}\0${baseName}`;
    const count = (seenCaseKeys.get(uniqueKey) ?? 0) + 1;
    seenCaseKeys.set(uniqueKey, count);
    // Avoid double-counting identical repeated testcase entries inside the same suite
    const testId = count > 1 ? `${baseName}#${count}` : baseName;
    executedTestIds.push(
      redact(
        c.file
          ? `${c.file}::${testId}`
          : c.classname
            ? `${c.classname}::${testId}`
            : testId,
      ),
    );
    testsRan++;
    if (c.status === "skip") testsSkipped++;
    else if (c.status === "fail" || c.status === "error") {
      testsFailed++;
      rawFailures.push({
        name: baseName,
        suite: c.classname || currentSuiteName || undefined,
        file: c.file,
        line: c.line,
        reason: c.reason ? redact(c.reason).slice(0, 200) : undefined,
        isError: c.status === "error",
      });
    } else {
      testsPassed++;
    }
  };

  while (i < len) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) break;
    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      i = end < 0 ? len : end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      const body = xml.slice(lt + 9, end < 0 ? len : end);
      if (currentCase && currentCase.status !== "pass" && !currentCase.reason) {
        currentCase.reason = body.trim();
      }
      i = end < 0 ? len : end + 3;
      continue;
    }
    if (xml.startsWith("<?", lt) || xml.startsWith("<!", lt)) {
      const end = xml.indexOf(">", lt + 2);
      i = end < 0 ? len : end + 1;
      continue;
    }
    const gt = xml.indexOf(">", lt + 1);
    if (gt < 0) break;
    const rawTag = xml.slice(lt + 1, gt).trim();
    i = gt + 1;

    if (!rawTag) continue;
    const isClose = rawTag.startsWith("/");
    const isSelfClose = rawTag.endsWith("/");
    const inner = rawTag
      .slice(isClose ? 1 : 0, isSelfClose ? -1 : undefined)
      .trim();
    const spaceIdx = inner.search(/\s/);
    const tagName = (
      spaceIdx < 0 ? inner : inner.slice(0, spaceIdx)
    ).toLowerCase();
    const attrStr = spaceIdx < 0 ? "" : inner.slice(spaceIdx + 1);

    if (isClose) {
      if (tagName === "testcase") flushCase();
      else if (tagName === "testsuite") {
        if (!suiteHasCases && inSuite && suiteAttrCounts.tests > 0) {
          testsRan += suiteAttrCounts.tests;
          testsFailed += suiteAttrCounts.failures + suiteAttrCounts.errors;
          testsSkipped += suiteAttrCounts.skipped;
          testsPassed += Math.max(
            0,
            suiteAttrCounts.tests -
              suiteAttrCounts.failures -
              suiteAttrCounts.errors -
              suiteAttrCounts.skipped,
          );
        }
        inSuite = false;
        currentSuiteName = "";
        suiteHasCases = false;
      }
      continue;
    }

    const attrs = parseAttrs(attrStr);
    if (tagName === "testsuite") {
      currentSuiteName = attrs.name ?? `suite-${suitesDetected + 1}`;
      const suiteId = `${currentSuiteName}:${attrs.file ?? ""}:${suitesDetected}`;
      if (!seenSuites.has(suiteId)) {
        seenSuites.add(suiteId);
        suitesDetected++;
      }
      inSuite = true;
      suiteHasCases = false;
      suiteAttrCounts = {
        tests: Number(attrs.tests ?? 0) || 0,
        failures: Number(attrs.failures ?? 0) || 0,
        errors: Number(attrs.errors ?? 0) || 0,
        skipped: Number(attrs.skipped ?? 0) || 0,
      };
      if (isSelfClose) {
        if (suiteAttrCounts.tests > 0) {
          testsRan += suiteAttrCounts.tests;
          testsFailed += suiteAttrCounts.failures + suiteAttrCounts.errors;
          testsSkipped += suiteAttrCounts.skipped;
          testsPassed += Math.max(
            0,
            suiteAttrCounts.tests -
              suiteAttrCounts.failures -
              suiteAttrCounts.errors -
              suiteAttrCounts.skipped,
          );
        }
        inSuite = false;
        currentSuiteName = "";
      }
    } else if (tagName === "testcase") {
      flushCase();
      currentCase = {
        name: attrs.name ?? "unnamed",
        classname: attrs.classname,
        file: attrs.file ? redact(attrs.file).replaceAll("\\", "/") : undefined,
        line: attrs.line ? Number(attrs.line) : undefined,
        status: "pass",
      };
      if (isSelfClose) flushCase();
    } else if (currentCase && (tagName === "failure" || tagName === "error")) {
      currentCase.status = tagName === "error" ? "error" : "fail";
      if (attrs.message) currentCase.reason = attrs.message;
      if (!isSelfClose && !currentCase.reason) {
        const nextLt = xml.indexOf("<", i);
        if (nextLt > i) {
          const text = decodeXmlEntities(xml.slice(i, nextLt)).trim();
          if (text) currentCase.reason = text.split(/\r?\n/)[0];
        }
      }
    } else if (currentCase && tagName === "skipped") {
      currentCase.status = "skip";
      if (attrs.message) currentCase.reason = attrs.message;
    }
  }
  flushCase();

  if (suitesDetected === 0 && testsRan === 0) return undefined;

  // Disambiguate failed test names only when duplicates exist
  const nameCounts = new Map<string, number>();
  for (const f of rawFailures) {
    nameCounts.set(f.name, (nameCounts.get(f.name) ?? 0) + 1);
  }
  const failedTestIds: string[] = [];
  const errorTestIds: string[] = [];
  const failedTestDetails: FailedTestDetail[] = [];
  for (const f of rawFailures) {
    const dup = (nameCounts.get(f.name) ?? 0) > 1;
    const id = dup
      ? f.file
        ? `${f.file}::${f.name}`
        : f.suite
          ? `${f.suite}::${f.name}`
          : f.name
      : f.name;
    if (f.isError) errorTestIds.push(id);
    else failedTestIds.push(id);
    failedTestDetails.push({
      id,
      name: f.name,
      ...(f.suite ? { suite: f.suite } : {}),
      ...(f.file ? { file: f.file } : {}),
      ...(f.line !== undefined ? { line: f.line } : {}),
      ...(f.reason ? { reason: f.reason } : {}),
    });
  }

  return {
    suitesDetected: suitesDetected || 1,
    testsRan,
    testsPassed,
    testsFailed,
    testsSkipped,
    expectedFailures: 0,
    executedTestIds,
    failedTestIds,
    errorTestIds,
    failedTestDetails,
    failureIdConfidence: "high",
    emptySuite: testsRan === 0,
    metricStatus: "complete",
  };
}
