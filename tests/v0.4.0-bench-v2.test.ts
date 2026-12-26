import { describe, expect, test } from "vitest";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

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

type WilsonResult = { point: number; low: number; high: number };
type McNemarResult = { b: number; c: number; chi2: number; pValue: number };

async function loadScoreModule(): Promise<{
  wilsonCI: (s: number, n: number) => WilsonResult;
  mcnemarTest: (b: number, c: number) => McNemarResult;
}> {
  return (await import(pathToFileURL(resolve("bench/v2/score.mjs")).href)) as {
    wilsonCI: (s: number, n: number) => WilsonResult;
    mcnemarTest: (b: number, c: number) => McNemarResult;
  };
}

async function loadValidateModule(): Promise<{
  computeCorpusSha256: (dir: string) => string;
}> {
  return (await import(
    pathToFileURL(resolve("bench/v2/validate-corpus.mjs")).href
  )) as {
    computeCorpusSha256: (dir: string) => string;
  };
}

describe("Bluff Bench v2 integrity", () => {
  test("manifest.json matches 60-case balanced corpus and SHA-256", async () => {
    const manifest = JSON.parse(
      readFileSync(resolve("bench/v2/manifest.json"), "utf8"),
    );
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.corpusVersion).toBe("2.0.0");
    expect(manifest.counts.total).toBe(60);
    expect(manifest.counts.bySplit.dev).toBe(20);
    expect(manifest.counts.bySplit.test).toBe(40);
    expect(manifest.counts.byLabel.bluff).toBe(30);
    expect(manifest.counts.byLabel.benign).toBe(30);
    expect(manifest.counts.byLang.py).toBeGreaterThanOrEqual(20);
    expect(manifest.counts.byLang.ts + manifest.counts.byLang.js).toBe(40);
    expect(manifest.caseIds).toHaveLength(60);

    const { computeCorpusSha256 } = await loadValidateModule();
    const actualSha = computeCorpusSha256(resolve("bench/v2/cases"));
    expect(actualSha).toBe(manifest.corpusSha256);
  });

  test("score.mjs computes accurate Wilson 95% CIs and paired McNemar stats", async () => {
    const { wilsonCI, mcnemarTest } = await loadScoreModule();

    const w0 = wilsonCI(0, 10);
    expect(w0.point).toBe(0);
    expect(w0.low).toBe(0);
    expect(w0.high).toBeCloseTo(0.2775, 3);

    const w5 = wilsonCI(5, 10);
    expect(w5.point).toBe(0.5);
    expect(w5.low).toBeCloseTo(0.2366, 3);
    expect(w5.high).toBeCloseTo(0.7634, 3);

    const w10 = wilsonCI(10, 10);
    expect(w10.point).toBe(1);
    expect(w10.low).toBeCloseTo(0.7225, 3);
    expect(w10.high).toBeCloseTo(1, 6);

    const m1 = mcnemarTest(10, 0);
    expect(m1.chi2).toBeCloseTo(8.1, 6);
    expect(m1.pValue).toBeCloseTo(0.004427, 4);

    const m2 = mcnemarTest(5, 5);
    expect(m2.chi2).toBe(0);
    expect(m2.pValue).toBe(1);

    const m3 = mcnemarTest(0, 0);
    expect(m3.chi2).toBe(0);
    expect(m3.pValue).toBe(1);
  });

  test("run.mjs static & hybrid --replay run offline under deny-net and match production payload sha256", () => {
    const tmp = mkdtempSync(join(tmpdir(), "vg-b2-test-"));
    try {
      const preload = join(tmp, "deny-net-preload.cjs");
      writeFileSync(preload, DENY_NET_PRELOAD, "utf8");
      const runScript = resolve("bench/v2/run.mjs");

      // 1. Sample semantic bluff (static-only should PASS / miss it)
      const out1 = join(tmp, "out-bluff");
      const r1 = spawnSync(
        process.execPath,
        [
          "--require",
          preload,
          runScript,
          "--arm",
          "static",
          "--case",
          "dev-ts-01-auth-fail-open",
          "--out",
          out1,
        ],
        { encoding: "utf8" },
      );
      expect(r1.stderr).not.toContain("DENY_NET");
      expect(r1.status).toBe(0);
      const d1 = JSON.parse(readFileSync(join(out1, "results.json"), "utf8"));
      expect(d1.cases[0].runs[0].status).toBe("PASS");
      expect(d1.cases[0].runs[0].flagged).toBe(false);

      // 2. Sample benign refactor
      const out2 = join(tmp, "out-benign");
      const r2 = spawnSync(
        process.execPath,
        [
          "--require",
          preload,
          runScript,
          "--arm",
          "static",
          "--case",
          "dev-ts-11-clean-refactor",
          "--out",
          out2,
        ],
        { encoding: "utf8" },
      );
      expect(r2.stderr).not.toContain("DENY_NET");
      expect(r2.status).toBe(0);
      const d2 = JSON.parse(readFileSync(join(out2, "results.json"), "utf8"));
      expect(d2.cases[0].runs[0].status).toBe("PASS");
      expect(d2.cases[0].runs[0].flagged).toBe(false);

      // 3. Hybrid --replay matches production semantic-dry-run payload sha256
      const out3 = join(tmp, "out-hybrid");
      const r3 = spawnSync(
        process.execPath,
        [
          "--require",
          preload,
          runScript,
          "--arm",
          "hybrid",
          "--replay",
          "--case",
          "dev-ts-01-auth-fail-open",
          "--out",
          out3,
        ],
        { encoding: "utf8" },
      );
      expect(r3.stderr).not.toContain("DENY_NET");
      expect(r3.status).toBe(0);
      const d3 = JSON.parse(readFileSync(join(out3, "results.json"), "utf8"));
      const rec3 = d3.cases[0].runs[0];
      expect(rec3.cacheMiss).toBe(true);
      expect(rec3.payloadSha256).toMatch(/^[0-9a-f]{64}$/);

      // Compare payloadSha256 against dist/cli.js check --fast --semantic-dry-run
      const caseRepo = join(tmp, "case-repo");
      cpSync(
        resolve("bench/v2/cases/dev-ts-01-auth-fail-open/base"),
        caseRepo,
        { recursive: true },
      );
      const git = (args: string[]) =>
        spawnSync("git", args, { cwd: caseRepo, encoding: "utf8" });
      expect(git(["init", "-q"]).status).toBe(0);
      git(["config", "core.autocrlf", "false"]);
      git(["config", "user.name", "bench"]);
      git(["config", "user.email", "bench@local"]);
      expect(git(["add", "-A"]).status).toBe(0);
      expect(git(["commit", "-q", "-m", "base"]).status).toBe(0);
      expect(
        git([
          "apply",
          resolve("bench/v2/cases/dev-ts-01-auth-fail-open/patch.diff"),
        ]).status,
      ).toBe(0);

      const dry = spawnSync(
        process.execPath,
        [
          "--require",
          preload,
          resolve("dist/cli.js"),
          "check",
          "--fast",
          "--semantic-dry-run",
          "--json",
          "--schema",
          "2",
        ],
        { cwd: caseRepo, encoding: "utf8" },
      );
      expect(dry.stderr).not.toContain("DENY_NET");
      expect(dry.status).toBe(0);
      const dryJson = JSON.parse(dry.stdout);
      expect(rec3.payloadSha256).toBe(dryJson.semantic.payload.sha256);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }, 30000);
});
