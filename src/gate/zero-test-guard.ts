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

export function metrics(text: string) {
  const unit = /^Ran (\d+) tests? in .+$/m.exec(text);
  const final = /^(?:OK|FAILED|NO TESTS RAN)(?: \((.*)\))?\s*$/m.exec(text);
  if (unit && final) {
    const read = (key: string) =>
      Number(
        final[1]?.match(new RegExp("(?:^|, )" + key + "=(\\d+)"))?.[1] ?? 0,
      );
    const testsRan = Number(unit[1]),
      testsSkipped = read("skipped"),
      expectedFailures = read("expected failures");
    const testsFailed =
      read("failures") + read("errors") + read("unexpected successes");
    return {
      testsRan,
      testsPassed: Math.max(
        0,
        testsRan - testsFailed - testsSkipped - expectedFailures,
      ),
      testsFailed,
      testsSkipped,
      expectedFailures,
    };
  }
  const node = /^[#ℹ] tests (\d+)/m.exec(text);
  const summary = text
    .split(/\r?\n/)
    .reverse()
    .find(
      (line) =>
        /^\s*Tests:?\s+\d+ (?:passed|failed|skipped|todo|pending|failures?|errors?)\b/i.test(
          line,
        ) ||
        /^=*\s*\d+ (?:passed|failed|skipped|xfailed|errors?)\b.*\bin [\d.]+s/.test(
          line,
        ),
    );
  const mocha = /^\s*(\d+) passing\b/m.exec(text);
  if (!node && !summary && !mocha) return;
  const count = (key: string) =>
    Number(
      node
        ? (text.match(new RegExp("^[#ℹ] " + key + " (\\d+)", "m"))?.[1] ?? 0)
        : ((summary ?? text).match(
            new RegExp("(\\d+) (?:" + key + ")\\b"),
          )?.[1] ?? 0),
    );
  const testsPassed = node
    ? count("pass")
    : summary
      ? count("passed")
      : Number(mocha![1]);
  const testsFailed = node
    ? count("fail")
    : count("failed|failures?|failing") + count("errors?");
  const testsSkipped = count("skipped") + count("todo") + count("pending");
  const expectedFailures = count("xfailed");
  return {
    testsRan: node
      ? Number(node[1])
      : testsPassed + testsFailed + testsSkipped + expectedFailures,
    testsPassed,
    testsFailed,
    testsSkipped,
    expectedFailures,
  };
}
