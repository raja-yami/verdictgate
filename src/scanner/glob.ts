// Linear-time glob matcher supporting exact paths, "*", "**", and "?".
// Normalizes backslashes to POSIX "/" and avoids catastrophic regex backtracking.
export function normalizePath(p: string) {
  return p.replaceAll("\\", "/").replace(/^\.\//, "");
}

export function matchGlob(pattern: string, input: string): boolean {
  const pat = normalizePath(pattern);
  const str = normalizePath(input);
  if (pat === str) return true;
  if (pat.endsWith("/**")) {
    const prefix = pat.slice(0, -3);
    if (str === prefix || str.startsWith(prefix + "/")) return true;
  }
  const p = Array.from(pat);
  const s = Array.from(str);
  const m = p.length;
  const n = s.length;
  // DP row: prev[j] = pattern[0..i) matches str[0..j)
  let dp = new Uint8Array(n + 1);
  dp[0] = 1;
  let i = 0;
  while (i < m) {
    const ch = p[i];
    // Handle "**" segment (matches zero or more path segments including "/")
    if (ch === "*" && p[i + 1] === "*") {
      let nextI = i + 2;
      const slash = p[nextI] === "/";
      if (slash) nextI++;
      const reach = new Uint8Array(n + 1);
      const next = new Uint8Array(n + 1);
      // Matches empty or extends previous matches across any char
      for (let j = 0; j <= n; j++) {
        reach[j] = dp[j] || (j ? reach[j - 1] : 0);
        next[j] = slash
          ? dp[j] || (j && s[j - 1] === "/" && reach[j - 1])
            ? 1
            : 0
          : reach[j];
      }
      dp = next;
      i = nextI;
      continue;
    }
    const next = new Uint8Array(n + 1);
    if (ch === "*") {
      // Single "*" matches any chars except "/"
      for (let j = 0; j <= n; j++) {
        if (dp[j]) next[j] = 1;
        else if (j > 0 && s[j - 1] !== "/" && next[j - 1]) next[j] = 1;
      }
    } else if (ch === "?") {
      for (let j = 1; j <= n; j++) {
        if (dp[j - 1] && s[j - 1] !== "/") next[j] = 1;
      }
    } else {
      for (let j = 1; j <= n; j++) {
        if (dp[j - 1] && s[j - 1] === ch) next[j] = 1;
      }
    }
    dp = next;
    i++;
  }
  return dp[n] === 1;
}
