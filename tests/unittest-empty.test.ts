import { test, expect } from "vitest";
import { run } from "../src/gate/runner";

test("unittest NO TESTS RAN preserves the nonzero runner exit", async () => {
  const cmd = "node -e \"process.stderr.write('Ran 0 tests in 0.000s\\nNO TESTS RAN\\n');process.exitCode=5\"";
  expect(await run("unittest", cmd, 10000, true)).toMatchObject({
    exit: 5,
    testsRan: 0,
    error: "ZERO_TESTS",
  });
}, 15000);
