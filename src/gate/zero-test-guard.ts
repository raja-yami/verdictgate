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
