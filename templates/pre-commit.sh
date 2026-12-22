#!/bin/sh
# verdictgate pre-commit
if command -v verdictgate >/dev/null 2>&1; then
  exec verdictgate check --staged --strict
fi
exec npx --offline --yes verdictgate check --staged --strict
