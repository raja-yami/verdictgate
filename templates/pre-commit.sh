#!/bin/sh
# verdictgate pre-commit
ROOT=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
if [ -x "$ROOT/node_modules/.bin/verdictgate" ]; then
  exec "$ROOT/node_modules/.bin/verdictgate" check --staged --strict
fi
if command -v verdictgate >/dev/null 2>&1; then
  exec verdictgate check --staged --strict
fi
exec npx --offline --yes verdictgate check --staged --strict
