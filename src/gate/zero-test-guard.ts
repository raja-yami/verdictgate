export function zero(output: string) {
  const text = output.replace(
    /\b\d+\s+(?:tests?\s+)?(?:fail(?:ed|ures?)?|errors?|skipped|pending|todo)\b/gi,
    "",
  );
  if (
    /\b[1-9]\d*\s+(?:tests?\s+)?(?:passed|passing|ok|executed)\b|\b(?:pass(?:ed)?|ok|executed)\s*[:=]?\s*[1-9]\d*\b/im.test(
      text,
    )
  )
    return false;
  return /\b(?:no tests? (?:found|ran|collected|files found)|collected 0 items?|(?:tests|pass(?:ed)?|ok|executed)\s*[:=]?\s*0\b|0 (?:tests?|passed|passing|ok|executed)\b|0 of \d+ tests? executed)/i.test(
    text,
  );
}

function suite() {
  return {
    testsRan: 0,
    testsPassed: 0,
    testsFailed: 0,
    testsSkipped: 0,
    testsDeselected: 0,
    expectedFailures: 0,
  };
}
export function metrics(text: string) {
  const total = suite();
  let suitesDetected = 0,
    emptySuite = false,
    partial = false,
    files = 0;
  let pending: "node" | "mocha" | "unit" | "summary" | undefined;
  let current = suite(),
    passSeen = false;
  function flush() {
    if (!pending) return;
    if (pending === "node") {
      if (!passSeen && current.testsRan) partial = true;
      if (files && current.testsRan === files && current.testsPassed === files)
        current = suite();
      files = 0;
    }
    if (pending === "unit" && !passSeen) partial = true;
    if (pending === "mocha")
      current.testsRan =
        current.testsPassed + current.testsSkipped + current.testsFailed;
    if (!current.testsRan) emptySuite = true;
    for (const key of Object.keys(total) as (keyof typeof total)[])
      total[key] += current[key];
    suitesDetected++;
    current = suite();
    pending = undefined;
    passSeen = false;
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^(?:ok \d+ - |✔ ).+\.(?:[cm]?[jt]sx?)(?: \([\d.]+ms\))?$/.test(line)) {
      if (pending === "node") flush();
      files++;
      continue;
    }
    const node = /^[#ℹ] (tests|pass|fail|cancelled|skipped|todo) (\d+)/.exec(
      line,
    );
    if (node) {
      const n = +node[2];
      if (node[1] === "tests") {
        flush();
        pending = "node";
        current.testsRan = n;
      } else if (node[1] === "pass") {
        current.testsPassed = n;
        passSeen = true;
      } else if (node[1] === "fail" || node[1] === "cancelled") {
        if (pending === "node") current.testsFailed += n;
        else total.testsFailed += n;
      } else if (pending === "node") current.testsSkipped += n;
      continue;
    }
    const ran = /^Ran (\d+) tests? in /.exec(line);
    if (ran) {
      flush();
      pending = "unit";
      current.testsRan = +ran[1];
      continue;
    }
    const final = /^(OK|FAILED|NO TESTS RAN)(?: \((.*)\))?$/.exec(line);
    if (final) {
      if (pending !== "unit") {
        if (final[1] === "FAILED") total.testsFailed++;
        if (final[1] === "NO TESTS RAN") emptySuite = true;
        continue;
      }
      const get = (key: string) =>
        Number(
          final[2]?.match(new RegExp("(?:^|, )" + key + "=(\\d+)"))?.[1] ?? 0,
        );
      current.testsSkipped = get("skipped");
      current.expectedFailures = get("expected failures");
      current.testsFailed =
        get("failures") + get("errors") + get("unexpected successes") ||
        (final[1] === "FAILED" ? 1 : 0);
      current.testsPassed = Math.max(
        0,
        current.testsRan -
          current.testsSkipped -
          current.expectedFailures -
          current.testsFailed,
      );
      passSeen = true;
      flush();
      continue;
    }
    const mocha = /^(\d+) (passing|pending|failing)\b/.exec(line);
    if (mocha && !/ in [\d.]+s/.test(line)) {
      if (mocha[2] === "passing") {
        flush();
        pending = "mocha";
        current.testsPassed = +mocha[1];
      } else if (pending === "mocha") {
        if (mocha[2] === "pending") current.testsSkipped += +mocha[1];
        else current.testsFailed += +mocha[1];
      }
      continue;
    }
    if (
      /^Tests:?\s+\d+ (?:passed|failed|skipped|todo|pending|failures?|errors?|total)\b/i.test(
        line,
      ) ||
      /^=*\s*\d+ (?:passed|failed|skipped|xfailed|xpassed|errors?|warnings?|deselected)\b.*\bin [\d.]+s/.test(
        line,
      )
    ) {
      flush();
      pending = "summary";
      for (const m of line.matchAll(
        /(\d+) (passed|failed|failures?|errors?|skipped|todo|pending|xfailed|xpassed|deselected)\b/gi,
      )) {
        const n = +m[1],
          key = m[2].toLowerCase();
        if (key === "passed") current.testsPassed += n;
        else if (key === "xfailed") current.expectedFailures += n;
        else if (key === "deselected") current.testsDeselected += n;
        else if (/^(skipped|pending|todo)$/.test(key))
          current.testsSkipped += n;
        else current.testsFailed += n;
      }
      current.testsRan =
        current.testsPassed +
        current.testsFailed +
        current.testsSkipped +
        current.expectedFailures;
      flush();
      continue;
    }
    if (
      /^(?:no tests? (?:were )?(?:ran|found|collected|files found)|collected 0 items?|0 tests?\b)/i.test(
        line,
      )
    )
      emptySuite = true;
  }
  flush();
  if (!suitesDetected && !total.testsFailed && !emptySuite) return;
  return {
    ...total,
    suitesDetected,
    emptySuite,
    metricStatus:
      partial || !suitesDetected ? ("partial" as const) : ("complete" as const),
  };
}
