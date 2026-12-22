import { test, expect } from "vitest";
import { readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { repo } from "./repo";

test("range spans old violation, ignores dirty files", () => {
  const r = repo();
  r.save("a.py", "a=1");
  r.commit();
  const base = r.git("rev-parse", "HEAD");
  r.save("test_x.py", "@unittest.skip('temporary')");
  r.commit();
  r.save("a.py", "a=2");
  r.commit();
  r.save("test_x.py", "");
  r.save("other.ts", "it.skip()");
  expect(r.check("--fast", "--base", base)).toMatchObject({
    exit: 1,
    findings: [{ rule: "TEST_SKIPPED", file: "test_x.py" }],
  });
  expect(r.check("--fast", "--base=HEAD~1")).toMatchObject({
    exit: 0,
    findings: [],
  });
  for (const args of [
    ["--base", "unknown"],
    ["--base", "HEAD", "--staged"],
  ])
    expect(r.check(...args)).toMatchObject({ status: "ERROR", exit: 2 });
}, 30000);
test("empty snapshot never executes worktree", () => {
  const r = repo();
  r.save(
    "package.json",
    JSON.stringify({ scripts: { test: "echo ok > ran" } }),
  );
  expect(r.check("--staged")).toMatchObject({
    status: "ERROR",
    exit: 2,
    note: "Empty Git index",
  });
  expect(existsSync(join(r.cwd, "ran"))).toBe(false);
  expect(readdirSync(r.root).filter((n) => n.startsWith("vg-index-"))).toEqual(
    [],
  );
}, 30000);
