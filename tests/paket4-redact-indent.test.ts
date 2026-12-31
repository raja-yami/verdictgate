import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { resolveReportTarget } from "../src/cli/output";
import { readContainedRegularFile } from "../src/gate/path";
import { redact, sanitize } from "../src/reporter/redact";
import {
  buildEgressPayload,
  canonicalPayload,
  hasResidualSecret,
  redactText,
} from "../src/semantic/redact-egress";
import { fixture } from "./paket3-fixture";

const j = (...parts: string[]) => parts.join("");

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function measure(ws: string) {
  let c = 0;
  let v4 = 0;
  let v8 = 0;
  for (let i = 0; i < ws.length; i++) {
    c++;
    if (ws.charCodeAt(i) === 9) {
      v4 += 4 - (v4 % 4);
      v8 += 8 - (v8 % 8);
    } else {
      v4++;
      v8++;
    }
  }
  return { c, v4, v8 };
}

function expectIdempotent(input: string, expected: string) {
  const out = redact(input);
  expect(out).toBe(expected);
  expect(redact(out)).toBe(out);
  expect(sanitize({ text: input })).toEqual({ text: expected });
}

describe("P0-5 multiline header tab-vs-space folding (16 cases)", () => {
  test("(1) 4 spaces vs 1 tab (LF and CRLF) redacts continuation", () => {
    for (const nl of ["\n", "\r\n"]) {
      const input = `    Authorization: tokA${nl}\tcontB${nl}    Host: example.com`;
      const expected = `    Authorization: [REDACTED]${nl}\t[REDACTED]${nl}    Host: example.com`;
      expectIdempotent(input, expected);
    }
  });

  test("(2) 1 tab vs 4 spaces redacts continuation", () => {
    const input = "\tAuthorization: tokA\n    contB\n\tHost: example.com";
    const expected = "\tAuthorization: [REDACTED]\n    [REDACTED]\n\tHost: example.com";
    expectIdempotent(input, expected);
  });

  test("(3) 2 spaces vs 1 tab (v4) redacts continuation", () => {
    const input = "  Authorization: tokA\n\tcontB\n  Host: example.com";
    const expected = "  Authorization: [REDACTED]\n\t[REDACTED]\n  Host: example.com";
    expectIdempotent(input, expected);
  });

  test("(4) 1 tab vs 1 tab (aligned sibling) preserves sibling", () => {
    const input = "\tAuthorization: tokA\n\tHost: example.com\n\tAccept: */*";
    const expected = "\tAuthorization: [REDACTED]\n\tHost: example.com\n\tAccept: */*";
    expectIdempotent(input, expected);
  });

  test("(5) column 0 vs 1 space and 1 tab redacts both continuations", () => {
    const input = "Authorization: tokA\n contB\n\tcontC\nHost: example.com";
    const expected = "Authorization: [REDACTED]\n [REDACTED]\n\t[REDACTED]\nHost: example.com";
    expectIdempotent(input, expected);
  });

  test("(6) continuation starting with NBSP and em-space redacts continuation", () => {
    const input = "Authorization: tokA\n\u00a0contNBSP\n\u2003contEM\nHost: example.com";
    const expected = "Authorization: [REDACTED]\n\u00a0[REDACTED]\n\u2003[REDACTED]\nHost: example.com";
    expectIdempotent(input, expected);
  });

  test("(7) 3 spaces + 1 tab vs 5 spaces redacts continuation in both directions", () => {
    const a = "   \tAuthorization: tokA\n     contB\n   \tHost: example.com";
    const aExp = "   \tAuthorization: [REDACTED]\n     [REDACTED]\n   \tHost: example.com";
    expectIdempotent(a, aExp);

    const b = "     Authorization: tokA\n   \tcontB\n     Host: example.com";
    const bExp = "     Authorization: [REDACTED]\n   \t[REDACTED]\n     Host: example.com";
    expectIdempotent(b, bExp);
  });

  test("(8) truly empty line in the middle terminates header block", () => {
    const input = "Authorization: tokA\n\n    body-after-blank\nHost: example.com";
    const expected = "Authorization: [REDACTED]\n\n    body-after-blank\nHost: example.com";
    expectIdempotent(input, expected);
  });

  test("(9) whitespace-only line in the middle continues header block", () => {
    const input = "Authorization: tokA\n   \n    cont-after-ws\nHost: example.com";
    const expected = "Authorization: [REDACTED]\n   \n    [REDACTED]\nHost: example.com";
    expectIdempotent(input, expected);
  });

  test("(10) standalone CR terminator matches LF behavior and preserves CR", () => {
    const input = "  Authorization: tokA\r\tcontB\r  Host: example.com";
    const expected = "  Authorization: [REDACTED]\r\t[REDACTED]\r  Host: example.com";
    expectIdempotent(input, expected);
  });

  test("(11) empty first-line value still redacts continuation", () => {
    const input = "Authorization:\n    Bearer x";
    const expected = "Authorization:\n    [REDACTED]";
    expectIdempotent(input, expected);
  });

  test("(12) indented continuation with key: value is swallowed whole", () => {
    const input =
      "Authorization: tokA\n  realm: internal-realm\n  password: inline-password\n  note: opaque-data\nHost: example.com";
    const expected =
      "Authorization: [REDACTED]\n  [REDACTED]\n  [REDACTED]\n  [REDACTED]\nHost: example.com";
    expectIdempotent(input, expected);
  });

  test("(13) Cookie, Set-Cookie, Proxy-Authorization, and Authorization with aligned siblings", () => {
    const input = [
      "  Host: example.com",
      "  Authorization: Bearer secretA",
      "    contAuth",
      "  Accept: application/json",
      "  Cookie: sid=secretB",
      "\tcontCookie",
      "  X-Request-Id: req-1",
      "  Proxy-Authorization: Basic dXNlcjpwYXNz",
      "  Set-Cookie: sid=secretC; HttpOnly",
    ].join("\n");
    const expected = [
      "  Host: example.com",
      "  Authorization: [REDACTED]",
      "    [REDACTED]",
      "  Accept: application/json",
      "  Cookie: [REDACTED]",
      "\t[REDACTED]",
      "  X-Request-Id: req-1",
      "  Proxy-Authorization: [REDACTED]",
      "  Set-Cookie: [REDACTED]",
    ].join("\n");
    expectIdempotent(input, expected);
  });

  test("(14) idempotency across all CRLF, LF, and CR terminator variants", () => {
    const samples = [
      "Authorization: a\r\n\tb\r\nHost: ok",
      "\tCookie: a=1\n  b=2\n\tHost: ok",
      "  Proxy-Authorization: Basic dXNlcjpwYXNz\r   extra\r  Accept: ok",
      "Set-Cookie:\n\t\n  sid=xyz\nHost: ok",
    ];
    for (const s of samples) {
      const once = redact(s);
      expect(redact(once)).toBe(once);
    }
  });

  test("(15) property test: 10,000 random space/tab combinations leak 0 continuations", () => {
    const rnd = mulberry32(0x1a2b3c4d);
    const makeWs = () => {
      const len = Math.floor(rnd() * 9);
      let s = "";
      for (let i = 0; i < len; i++) s += rnd() < 0.5 ? " " : "\t";
      return s;
    };
    const token = "CONT_SECRET_9911";
    let contCount = 0;
    let siblingCount = 0;
    for (let i = 0; i < 10_000; i++) {
      const hdrWs = makeWs();
      const nextWs = makeWs();
      const hdr = measure(hdrWs);
      const nxt = measure(nextWs);
      const isCont = nxt.c > hdr.c || nxt.v4 > hdr.v4 || nxt.v8 > hdr.v8;
      const input = `${hdrWs}Authorization: firsttok\n${nextWs}${token}\n${hdrWs}Host: safe.example`;
      const out = redact(input);
      if (isCont) {
        contCount++;
        if (out.includes(token)) {
          expect(out).not.toContain(token);
        }
      } else {
        siblingCount++;
        if (!out.includes(token)) {
          expect(out).toContain(token);
        }
      }
      if (!out.includes("Host: safe.example")) {
        expect(out).toContain("Host: safe.example");
      }
    }
    expect(contCount).toBeGreaterThan(1000);
    expect(siblingCount).toBeGreaterThan(1000);
  }, 30_000);

  test("(16) performance: 200 KB alternating space/tab line finishes under 200 ms", () => {
    const input = " \t".repeat(100_000);
    const start = performance.now();
    const out = redact(input);
    const elapsed = performance.now() - start;
    expect(out.length).toBe(input.length);
    expect(elapsed).toBeLessThan(200);
  });
});

describe("local vs egress parity and regression checks", () => {
  const parityCases: Array<{ name: string; input: string; secrets: string[] }> = [
    {
      name: "PGP private key block",
      input: [
        "-----BEGIN PGP PRIVATE KEY BLOCK-----",
        "Version: GnuPG v2",
        "",
        "lQdGBF1234567890SECRETKEYBODY==",
        "-----END PGP PRIVATE KEY BLOCK-----",
      ].join("\n"),
      secrets: ["lQdGBF1234567890SECRETKEYBODY==", "PGP PRIVATE KEY"],
    },
    {
      name: "X-Api-Key header",
      input: "X-Api-Key: secret_api_val_99",
      secrets: ["secret_api_val_99"],
    },
    {
      name: "JSON Cookie capitalized",
      input: '{"Cookie": "session=abc123xyz"}',
      secrets: ["abc123xyz", "session="],
    },
    {
      name: "JSON cookie lowercase",
      input: '{"cookie":"sid=abc123xyz"}',
      secrets: ["abc123xyz", "sid="],
    },
    {
      name: "escaped JSON password",
      input: '\\"password\\":\\"hunter2secret\\"',
      secrets: ["hunter2secret"],
    },
    {
      name: "escaped JSON Cookie",
      input: '{\\"Cookie\\":\\"session=escaped999\\"}',
      secrets: ["escaped999"],
    },
    {
      name: "cookie= assignment",
      input: "cookie=sid_val_12345",
      secrets: ["sid_val_12345"],
    },
    {
      name: "private_key= assignment",
      input: "private_key=pk_val_12345",
      secrets: ["pk_val_12345"],
    },
    {
      name: "client_key: assignment",
      input: "client_key: ck_val_12345",
      secrets: ["ck_val_12345"],
    },
    {
      name: "passphrase= assignment",
      input: "passphrase=pp_val_12345",
      secrets: ["pp_val_12345"],
    },
    {
      name: "credentials= assignment",
      input: "credentials=cred_val_12345",
      secrets: ["cred_val_12345"],
    },
    {
      name: "pwd= assignment",
      input: "pwd=pwd_val_12345",
      secrets: ["pwd_val_12345"],
    },
    {
      name: "session= assignment",
      input: "session=sess_val_12345",
      secrets: ["sess_val_12345"],
    },
    {
      name: "Stripe sk_live_ token",
      input: j("const k = '", "sk_", "live_", "51AbCdEfGhIjKlMnOpQrStUvWx';"),
      secrets: ["51AbCdEfGhIjKlMnOpQrStUvWx"],
    },
    {
      name: "Google OAuth ya29. token",
      input: j("const t = '", "ya29", ".a0AfH6SMBxQ1w2e3r4t5y6u7i8o9p0';"),
      secrets: ["a0AfH6SMBxQ1w2e3r4t5y6u7i8o9p0"],
    },
    {
      name: "Slack webhook URL",
      input: j("https://hooks.", "slack.com/services/", "T00011122/B00033344/Xy12Zw34Vu56Ts78"),
      secrets: ["T00011122", "Xy12Zw34Vu56Ts78"],
    },
    {
      name: "URL query ?sig= and &key=",
      input: "https://example.com/api?sig=my_sig_98765&key=my_key_54321&ok=1",
      secrets: ["my_sig_98765", "my_key_54321"],
    },
    {
      name: "Authorization Bearer lowercase token",
      input: "Authorization: Bearer abcdefghij",
      secrets: ["abcdefghij"],
    },
    {
      name: "Authorization Basic base64 token",
      input: "Authorization: Basic dXNlcjpwYXNz",
      secrets: ["dXNlcjpwYXNz"],
    },
    {
      name: "Proxy-Authorization header",
      input: "Proxy-Authorization: Basic dXNlcjpwYXNz",
      secrets: ["dXNlcjpwYXNz"],
    },
    {
      name: "Cookie header",
      input: "Cookie: sid=abcdefghij; theme=dark",
      secrets: ["abcdefghij"],
    },
    {
      name: "Set-Cookie header",
      input: "Set-Cookie: sid=abcdefghij; HttpOnly",
      secrets: ["abcdefghij"],
    },
  ];

  test.each(parityCases)("$name is redacted in both local and egress paths", ({ input, secrets }) => {
    const localOut = redact(input);
    const localAgain = redact(localOut);
    expect(localAgain).toBe(localOut);
    for (const s of secrets) {
      expect(localOut).not.toContain(s);
    }

    const lines = input.split("\n").map((text, idx) => ({
      file: "src/app.txt",
      line: idx + 1,
      text,
      added: true,
    }));
    const payload = buildEgressPayload({ sets: [lines] });
    const wire = canonicalPayload(payload.files);
    for (const s of secrets) {
      expect(wire).not.toContain(s);
    }
    expect(payload.redactions + payload.droppedHunks).toBeGreaterThan(0);
  });

  test("author: Jane Doe is not redacted in local or egress paths (P1-7)", () => {
    expect(redact("author: Jane Doe")).toBe("author: Jane Doe");
    expect(redact('{"author": "Jane Doe"}')).toBe('{"author": "Jane Doe"}');
    expect(redactText("author: Jane Doe", "README.md")).toEqual({
      text: "author: Jane Doe",
      redactions: 0,
    });
    expect(redactText('const author = "Jane Doe";', "src/a.ts")).toEqual({
      text: 'const author = "Jane Doe";',
      redactions: 0,
    });
  });

  test("hasResidualSecret blocks partial redaction leftovers (P0-2)", () => {
    expect(hasResidualSecret(["Authorization: [REDACTED] abcdefghij"])).toBe(true);
    expect(hasResidualSecret(["Proxy-Authorization: [REDACTED] extra"])).toBe(true);
    expect(hasResidualSecret(["Cookie: [REDACTED]; sid=abc"])).toBe(true);
    expect(hasResidualSecret(["Set-Cookie: [REDACTED]; HttpOnly"])).toBe(true);
    expect(hasResidualSecret(['curl -H "Authorization: Bearer secretvalue" https://example.com'])).toBe(true);
    expect(hasResidualSecret(["SECRET_TOKEN=[REDACTED] trailing_leak"])).toBe(true);
    expect(hasResidualSecret(["Authorization: [REDACTED]"])).toBe(false);
    expect(hasResidualSecret(["Cookie: [REDACTED]"])).toBe(false);
  });
});

describe("linear-time regex performance (P1-1)", () => {
  const perfInputs: Array<[string, string]> = [
    ["50k 'a'", "a".repeat(50_000)],
    ["25k 'a.'", "a.".repeat(25_000)],
    ["5k 'password='", "password=".repeat(5_000)],
    ["10k '\\n\\t'", "\n\t".repeat(10_000)],
  ];

  test.each(perfInputs)("%s completes under 200 ms locally and on egress", (_label, input) => {
    const t0 = performance.now();
    const localOut = redact(input);
    const localMs = performance.now() - t0;
    expect(localOut.length).toBeGreaterThan(0);
    expect(localMs).toBeLessThan(200);

    const t1 = performance.now();
    const egressOut = redactText(input, "src/perf.ts");
    const egressMs = performance.now() - t1;
    expect(egressOut.text.length).toBeGreaterThan(0);
    expect(egressMs).toBeLessThan(200);
  });
});

describe("ENOTDIR file-parent validation", () => {
  test("readContainedRegularFile and resolveReportTarget reject file-parent paths cleanly", () => {
    const repo = fixture();
    try {
      const file = join(repo.cwd, "not-a-dir.txt");
      writeFileSync(file, "content\n");
      expect(() => readContainedRegularFile(repo.cwd, repo.cwd, "not-a-dir.txt/report.tap")).toThrow(
        "Parent path must be a directory",
      );
      expect(() =>
        resolveReportTarget(new Map([["--report-dir", join(file, "nested")]])),
      ).toThrow("must be a directory");
      expect(() =>
        resolveReportTarget(new Map([["--report-full", join(file, "out.json")]])),
      ).toThrow("must be a directory");
    } finally {
      repo.close();
    }
  });
});
