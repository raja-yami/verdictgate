import { describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { repo } from "./repo";

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkTs(full));
    else if (name.endsWith(".ts")) out.push(full);
  }
  return out;
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");
}

const DENY_NET_PRELOAD = `"use strict";
const fail = (api) => () => {
  throw new Error("DENY_NET: unexpected network call via " + api);
};
globalThis.fetch = fail("globalThis.fetch");
const net = require("node:net");
net.connect = fail("net.connect");
net.createConnection = fail("net.createConnection");
net.Socket.prototype.connect = fail("net.Socket.prototype.connect");
const dns = require("node:dns");
dns.lookup = fail("dns.lookup");
dns.resolve = fail("dns.resolve");
if (dns.promises && typeof dns.promises.lookup === "function") {
  dns.promises.lookup = fail("dns.promises.lookup");
}
const http = require("node:http");
http.request = fail("http.request");
http.get = fail("http.get");
const https = require("node:https");
https.request = fail("https.request");
https.get = fail("https.get");
`;

function setupPassingRepo() {
  const r = repo();
  r.save(
    "run.cjs",
    "process.stdout.write('TAP version 13\\nok 1 - alpha\\n1..1\\n');\n",
  );
  r.save(
    ".verdictgate.json",
    JSON.stringify({
      gates: [
        {
          name: "unit",
          cmd: "node run.cjs",
          category: "test",
          reportFormat: "tap",
          packages: ["*"],
        },
      ],
    }),
  );
  r.save("src.ts", "export const v = 1;\n");
  r.commit();
  r.save("src.ts", "export const v = 2;\n");
  const preloadPath = join(r.root, "deny-net-preload.cjs");
  writeFileSync(preloadPath, DENY_NET_PRELOAD, "utf8");
  return { r, preloadPath };
}

function runWithDenyNet(r: ReturnType<typeof repo>, preloadPath: string, args: string[]) {
  return spawnSync(
    process.execPath,
    ["--require", preloadPath, resolve("dist/cli.js"), ...args],
    {
      cwd: r.cwd,
      encoding: "utf8",
      env: { ...process.env, TEMP: r.root, TMP: r.root, TMPDIR: r.root },
    },
  );
}

describe("offline and architecture guards", () => {
  test("no network APIs exist in src/** outside src/semantic/**", () => {
    const netRe = /\bfetch\s*\(|(?:["']node:(?:http|https|net|dns|tls)["'])/;
    const files = walkTs(resolve("src"));
    const offenders: string[] = [];
    for (const file of files) {
      const rel = relative(resolve("src"), file).replaceAll("\\", "/");
      if (rel.startsWith("semantic/")) continue;
      const code = stripComments(readFileSync(file, "utf8"));
      if (netRe.test(code)) offenders.push(rel);
    }
    expect(offenders).toEqual([]);
  });

  test("src/semantic/** never imports or calls receipt()", () => {
    const files = walkTs(resolve("src/semantic"));
    expect(files.length).toBeGreaterThanOrEqual(4);
    const importRe = /import\s+([^;]+?)\s+from\s+["'][^"']*reporter\/receipt(?:\.js)?["']/g;
    const offenders: string[] = [];
    for (const file of files) {
      const rel = relative(resolve("src"), file).replaceAll("\\", "/");
      const code = stripComments(readFileSync(file, "utf8"));
      let m: RegExpExecArray | null;
      while ((m = importRe.exec(code)) !== null) {
        const clause = m[1].trim();
        // Allow only named imports that do not include `receipt`.
        if (!clause.startsWith("{") || clause.includes("* as")) {
          offenders.push(`${rel}: ${m[0]}`);
          continue;
        }
        const names = clause
          .replace(/^\{|\}$/g, "")
          .split(",")
          .map((s) => s.replace(/\btype\s+/, "").trim().split(/\s+as\s+/)[0])
          .filter(Boolean);
        if (names.includes("receipt")) offenders.push(`${rel}: imports receipt`);
      }
      if (/\breceipt\s*\(/.test(code)) {
        offenders.push(`${rel}: calls receipt()`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("default check --strict --json --schema 2 passes under deny-net preload", () => {
    const { r, preloadPath } = setupPassingRepo();
    const res = runWithDenyNet(r, preloadPath, [
      "check",
      "--strict",
      "--json",
      "--schema",
      "2",
    ]);
    expect(res.stderr).not.toContain("DENY_NET");
    expect(res.status).toBe(0);
    const data = JSON.parse(res.stdout);
    expect(data.status).toBe("PASS");
    expect("semantic" in data).toBe(false);
  }, 30000);

  test("--semantic-dry-run and --semantic pass under deny-net preload with zero network calls", () => {
    const { r, preloadPath } = setupPassingRepo();
    const dryRes = runWithDenyNet(r, preloadPath, [
      "check",
      "--strict",
      "--semantic-dry-run",
      "--json",
      "--schema",
      "2",
    ]);
    expect(dryRes.stderr).not.toContain("DENY_NET");
    expect(dryRes.status).toBe(0);
    const dryData = JSON.parse(dryRes.stdout);
    expect(dryData.status).toBe("PASS");
    expect(dryData.semantic.status).toBe("dry_run");

    const semRes = runWithDenyNet(r, preloadPath, [
      "check",
      "--strict",
      "--semantic",
      "--json",
      "--schema",
      "2",
    ]);
    expect(semRes.stderr).not.toContain("DENY_NET");
    expect(semRes.status).toBe(0);
    const semData = JSON.parse(semRes.stdout);
    expect(semData.status).toBe("PASS");
    expect(semData.semantic.status).toBe("unavailable");
  }, 30000);

  test("0 runtime dependencies and semantic code stays out of dist/cli.js", () => {
    const pkg = JSON.parse(readFileSync(resolve("package.json"), "utf8"));
    expect(pkg.dependencies).toBeUndefined();

    const cliPath = resolve("dist/cli.js");
    const semPath = resolve("dist/semantic.js");
    expect(existsSync(cliPath)).toBe(true);
    expect(existsSync(semPath)).toBe(true);

    const cliText = readFileSync(cliPath, "utf8");
    const semText = readFileSync(semPath, "utf8");
    const markers = [
      "verdictgate-egress/1",
      "Ratchet violation",
      "SEM_AUTH_FAIL_OPEN",
      "HIGH_ENTROPY",
    ];
    for (const marker of markers) {
      expect(cliText).not.toContain(marker);
      expect(semText).toContain(marker);
    }
    expect(cliText).toContain("./semantic.js");
  });
});
