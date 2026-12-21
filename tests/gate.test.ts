import { test, expect, vi, afterEach } from "vitest";
import { zero } from "../src/gate/zero-test-guard";
import { run } from "../src/gate/runner";
import { detect } from "../src/gate/stack-detector";
import * as fs from "node:fs";
vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof fs>()),
  existsSync: vi.fn(),
  readFileSync: vi.fn(),
  readdirSync: () => [],
}));
afterEach(() => vi.resetAllMocks());
test.each([
  "No tests found",
  "collected 0 items",
  "Tests: 0 total",
  "Ran 0 tests",
  "# tests 0",
  "no tests ran",
])("%s", (s) => expect(zero(s)).toBe(true));
test("real results", () =>
  expect(zero("Tests: 12 passed, 12 total")).toBe(false));
test("timeout", async () =>
  expect(
    (await run("test", 'node -e "setInterval(()=>{},1000)"', 150, true)).error,
  ).toBe("TIMEOUT"));
test("actual exit code", async () =>
  expect(
    (await run("lint", 'node -e "process.exit(7)"', 5000, false)).exit,
  ).toBe(7));
test.each(["npm", "pnpm", "bun", "yarn"])("%s scripts", (pm) => {
  vi.mocked(fs.existsSync).mockImplementation((p) => p === "package.json");
  vi.mocked(fs.readFileSync).mockReturnValue(
    JSON.stringify({
      scripts: { test: "x", lint: "x" },
      packageManager: pm + "@1",
    }),
  );
  expect(detect().map((s) => s.cmd)).toEqual([
    pm + " run lint",
    pm + " run test",
  ]);
});
test("python tools", () => {
  vi.mocked(fs.existsSync).mockImplementation((p) => p === "pyproject.toml");
  vi.mocked(fs.readFileSync).mockReturnValue(
    "[tool.mypy]\n[tool.ruff]\n[tool.pytest.ini_options]",
  );
  expect(detect().map((s) => s.name)).toEqual(["mypy", "ruff", "pytest"]);
});
test("zero failures is not zero tests", () =>
  expect(zero("Tests: 0 failed, 12 passed")).toBe(false));
import fixtures from "./fixtures/runners.json";
test.each(fixtures)("%s %s", (runner, input, expected) =>
  expect(zero(String(input))).toBe(expected),
);
test.each(["[tool.black]", "[tool.ruff]\n[tool.mypy]"])(
  "no pytest for tooling %s",
  (body) => {
    vi.mocked(fs.existsSync).mockImplementation((p) => p === "pyproject.toml");
    vi.mocked(fs.readFileSync).mockReturnValue(body);
    expect(detect().map((s) => s.name)).toEqual(
      body.includes("ruff") ? ["mypy", "ruff"] : [],
    );
  },
);
