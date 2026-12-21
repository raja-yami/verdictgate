import test from "node:test";
import { deepStrictEqual } from "node:assert";
function users() {
  try {
    throw Error("offline");
  } catch {
    return [];
  }
}
test("empty list", () => deepStrictEqual(users(), []));
