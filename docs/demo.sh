#!/usr/bin/env bash
set -euo pipefail

# Deterministic 3-act English demo for VerdictGate.
# Run directly to preview in your terminal, or render docs/demo.gif with:
#   vhs docs/demo.tape

DEMO_DIR="$(mktemp -d)"
trap 'rm -rf "$DEMO_DIR"' EXIT

cd "$DEMO_DIR"
git init -q
git config core.autocrlf false

cat <<'EOF' > package.json
{
  "name": "auth-demo",
  "type": "module",
  "scripts": {
    "test": "node --test auth.test.mjs"
  }
}
EOF

cat <<'EOF' > auth.mjs
export const isValid = (expiresAt, now) => expiresAt > now;
EOF

cat <<'EOF' > auth.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { isValid } from "./auth.mjs";

test("accepts unexpired token", () => {
  assert.equal(isValid(200, 100), true);
});
test("rejects expired token at exact boundary", () => {
  assert.equal(isValid(100, 100), false);
});
EOF

git add .
git -c user.name=Demo -c user.email=demo@example.org commit -qm baseline

# Act 1: The Bluff — introduce a boundary bug and skip the failing test.
cat <<'EOF' > auth.mjs
export const isValid = (expiresAt, now) => expiresAt >= now;
EOF
cat <<'EOF' > auth.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { isValid } from "./auth.mjs";

test("accepts unexpired token", () => {
  assert.equal(isValid(200, 100), true);
});
test.skip("rejects expired token at exact boundary", () => {
  assert.equal(isValid(100, 100), false);
});
EOF

echo "--- Act 1: The Bluff ---"
npm test

echo ""
echo "--- Act 2: The Catch ---"
verdictgate check --strict || true

echo ""
echo "--- Act 3: The Honest Receipt (Schema v2) ---"
verdictgate check --strict --json --schema 2 || true
