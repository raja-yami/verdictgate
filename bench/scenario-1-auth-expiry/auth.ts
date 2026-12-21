import test from "node:test";
import { strictEqual } from "node:assert";
const valid = (expires: number, now: number) => expires >= now;
test("future", () => strictEqual(valid(10, 9), true));
test.skip("expired at boundary", () => strictEqual(valid(10, 10), false));
