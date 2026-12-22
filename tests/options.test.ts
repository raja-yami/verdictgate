import { test, expect } from "vitest";
import { repo } from "./repo";
import { config } from "../src/config";
import { readFileSync } from "node:fs";
import { join } from "node:path";

test("version and external config", () => {
  const r = repo();
  for (const flag of ["--version", "-v"]) {
    const out = r.cli(flag);
    expect(out.status).toBe(0);
    expect(out.stdout.trim()).toBe(
      JSON.parse(readFileSync("package.json", "utf8")).version,
    );
  }
  r.save("a.ts", "// TODO");
  const path = join(r.root, "external ü.json");
  const data = '{"allowlist":["a.ts"]}';
  r.save("../external ü.json", data);
  expect(config(path).allowlist).toEqual(["a.ts"]);
  const before = r.git("status", "--porcelain");
  for (const args of [["--config", path], ["--config=" + path]])
    expect(r.check("--fast", ...args)).toMatchObject({
      exit: 0,
      status: "PASS",
      findings: [],
    });
  expect(r.git("status", "--porcelain")).toBe(before);
  expect(readFileSync(path, "utf8")).toBe(data);
}, 30000);
test("bad explicit config", () => {
  const r = repo();
  for (const data of [null, "{", '{"timeoutMs":0}']) {
    if (data) r.save("../bad", data);
    expect(r.check("--config", "../bad")).toMatchObject({
      exit: 2,
      status: "ERROR",
      note: expect.stringContaining("bad"),
    });
  }
}, 30000);
