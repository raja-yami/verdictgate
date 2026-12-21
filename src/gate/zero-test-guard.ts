export function zero(output: string) {
  return /\b(?:no tests? (?:found|ran|collected|files found)|collected 0 items?|(?:tests?|passed)\s*[:=]?\s*0\b(?!\s+(?:failed|skipped))|0 (?:tests?|passed)\b(?!\s+failed)|0 of \d+ tests? executed)/i.test(
    output,
  );
}
