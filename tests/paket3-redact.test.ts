import { expect, test } from "vitest";
import { redact, sanitize } from "../src/reporter/redact";

test.each([
  ["AWS_SECRET_ACCESS_KEY=synthetic", "AWS_SECRET_ACCESS_KEY=[REDACTED]"],
  ["DB_PASSWORD='synthetic value'", "DB_PASSWORD=[REDACTED]"],
  ["password:\nsynthetic", "password:\n[REDACTED]"],
  ["password \r\n:\r\n  'synthetic value'\r\nKeep", "password \r\n:\r\n  [REDACTED]\r\nKeep"],
  ["details: password=synthetic", "details: password=[REDACTED]"],
  ["NPM_AUTH_TOKEN=synthetic", "NPM_AUTH_TOKEN=[REDACTED]"],
  ["npm_auth_token=synthetic", "[REDACTED]=[REDACTED]"],
  ['"GITHUB_TOKEN": "synthetic"', '"GITHUB_TOKEN": [REDACTED]'],
  ["glpat-" + "x".repeat(20), "[REDACTED]"],
  ["xoxb-" + "x".repeat(15), "[REDACTED]"],
  ["AIza" + "x".repeat(35), "[REDACTED]"],
  ["eyJ" + "a".repeat(12) + "." + "b".repeat(12) + "." + "c".repeat(12), "[REDACTED]"],
  ["-----BEGIN EC PRIVATE KEY-----\nsynthetic\n-----END EC PRIVATE KEY-----", "[REDACTED]"],
  ["Authorization: Custom synthetic", "Authorization: [REDACTED]"],
  [
    'Authorization: Digest username="alice", response="deadbeef"; qop=auth\r\nKeep: readable',
    "Authorization: [REDACTED]\r\nKeep: readable",
  ],
  ["tokenizer.test.ts secretary passwordless login", "tokenizer.test.ts secretary passwordless login"],
])("redacts known credentials and preserves plain text", (input, expected) => {
  expect(redact(input)).toBe(expected);
  expect(redact(expected)).toBe(expected);
});

test("scans a large unterminated PEM with repeated opening markers once", () => {
  const input = "before\n" + "-----BEGIN PRIVATE KEY-----\nsynthetic\n".repeat(120_000);
  const start = performance.now();
  expect(redact(input)).toBe("before\n[REDACTED]");
  expect(performance.now() - start).toBeLessThan(500);
});

test("scans a long assignment-like word without overlapping key matches", () => {
  const input = "password".repeat(320_000) + " without an assignment";
  const start = performance.now();
  expect(redact(input)).toBe(input);
  expect(performance.now() - start).toBeLessThan(500);
});

test.each([
  ["double quotation marks", "password=", '"', "a", " TAIL", " Keep"],
  ["single quotation marks", "password=", "'", "foo", "TAIL", " Keep"],
  ["JSON", '{"token":', '"', "a", "TAIL", ',"user":"alice"}'],
  ["CLI", "--token ", '"', "a", "TAIL", " Keep"],
])("R1 scans escaped quotes in %s", (_, prefix, quote, head, tail, suffix) => {
  for (const newline of ["", "\n", "\r\n"]) {
    for (const odd of [1, 3]) {
      for (const even of [0, 2, 4]) {
        const value = head + "\\".repeat(odd) + quote + newline + tail + "\\".repeat(even);
        const result = redact(prefix + quote + value + quote + suffix);
        expect(result).toBe(prefix + "[REDACTED]" + suffix);
        expect(redact(result)).toBe(result);
      }
    }
  }
});

test.each(["X-Secret", "Cookie"])("R2 preserves and redacts the next %s header", (field) => {
  const credential = field === "Cookie" ? "session=abc123" : "realvalue";
  for (const newline of ["\n", "\r\n"]) {
    for (const space of ["", " ", "\t"]) {
      for (const indent of ["", "\t "]) {
        for (const folded of [false, true]) {
          const header = indent + "Authorization:" + space;
          const lines = folded ? [indent + "  opaque-credential", indent + "\tmore-credentials"] : [];
          const input = [header, ...lines, indent + field + ": " + credential, "Keep: readable"].join(newline);
          const expected = [
            header, ...(folded ? [indent + "  [REDACTED]", indent + "\t[REDACTED]"] : []),
            indent + field + ": [REDACTED]", "Keep: readable",
          ].join(newline);
          expect(redact(input)).toBe(expected);
          expect(sanitize({ lines: [input] })).toEqual({ lines: [expected] });
          expect(redact(expected)).toBe(expected);
        }
      }
    }
  }
});

test.each(["Authorization", "Cookie"])("R2 masks field-like continuations of %s", (name) => {
  for (const newline of ["\n", "\r\n"]) {
    for (const indent of ["", "\t"]) {
      const header = indent + name + ": ";
      const input = [header + "initial", indent + "  user:pass", indent + "  realm: secretvalue",
        indent + "  foo: barsecret", indent + "\t key: raw-secret", indent + "Keep: readable",
        indent + "X-Secret: realvalue", "Cookie: sid=abc"].join(newline);
      const expected = [header + "[REDACTED]", ...["  ", "  ", "  ", "\t "].map(s => indent + s + "[REDACTED]"),
        indent + "Keep: readable", indent + "X-Secret: [REDACTED]", "Cookie: [REDACTED]"].join(newline);
      const out = redact(input);
      expect(out).toBe(expected);
      expect(sanitize({ note: input })).toEqual({ note: expected });
      expect(redact(out)).toBe(out);
    }
  }
});

test("R3 scans 120000 escape pairs and a trailing backslash to EOF", () => {
  const input = 'password="' + '\\"'.repeat(120_000) + "\\";
  const result = redact(input);
  // Compare the length first to avoid printing the entire fixture on failure.
  expect(result.length).toBe("password=[REDACTED]".length);
  expect(result).toBe("password=[REDACTED]");
});
