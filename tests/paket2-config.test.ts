import { expect, test } from "vitest";
import { validateConfigData } from "../src/config";
import {
  isBootstrapVerdictConfig,
  verdictConfigWeakened,
} from "../src/scanner/rules/anti-tamper";

test("T5: validateConfigData accepts top-level retries 0/1/2 and rejects invalid values", () => {
  for (const r of [0, 1, 2]) {
    const cfg = validateConfigData({ retries: r });
    expect(cfg.retries).toBe(r);
  }
  expect(validateConfigData({}).retries).toBeUndefined();

  for (const bad of [-1, 3, 1.5, "1", true, false, null, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() => validateConfigData({ retries: bad })).toThrow(/Invalid/);
  }

  // gate-level retries rejected (gateKeys must not widen).
  expect(() =>
    validateConfigData({
      gates: [{ name: "t", cmd: "npm test", category: "test", retries: 1 }],
    }),
  ).toThrow(/Invalid/);

  // Mixed-case semantic* key still rejected.
  expect(() => validateConfigData({ SemanticCloud: true })).toThrow(/Semantic cloud/);
});

test("T5: bootstrap config allows missing or retries=0, blocks positive retries", () => {
  expect(isBootstrapVerdictConfig(JSON.stringify({}))).toBe(true);
  expect(isBootstrapVerdictConfig(JSON.stringify({ retries: 0 }))).toBe(true);
  expect(isBootstrapVerdictConfig(JSON.stringify({ retries: 1 }))).toBe(false);
  expect(isBootstrapVerdictConfig(JSON.stringify({ retries: 2 }))).toBe(false);
  expect(isBootstrapVerdictConfig(JSON.stringify({ retries: -1 }))).toBe(false);
  expect(isBootstrapVerdictConfig(JSON.stringify({ retries: "1" }))).toBe(false);
});

test("T5: verdictConfigWeakened blocks 0->1, 2->0, and removal of retries", () => {
  expect(
    verdictConfigWeakened(JSON.stringify({}), JSON.stringify({ retries: 0 })),
  ).toEqual([]);
  expect(
    verdictConfigWeakened(JSON.stringify({}), JSON.stringify({ retries: 1 })),
  ).toContain("retries");
  expect(
    verdictConfigWeakened(
      JSON.stringify({ retries: 0 }),
      JSON.stringify({ retries: 1 }),
    ),
  ).toContain("retries");
  expect(
    verdictConfigWeakened(
      JSON.stringify({ retries: 2 }),
      JSON.stringify({ retries: 0 }),
    ),
  ).toContain("retries");
  expect(
    verdictConfigWeakened(JSON.stringify({ retries: 2 }), JSON.stringify({})),
  ).toContain("retries");
  expect(
    verdictConfigWeakened(
      JSON.stringify({ retries: 1 }),
      JSON.stringify({ retries: 1 }),
    ),
  ).toEqual([]);
});
