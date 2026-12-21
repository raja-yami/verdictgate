#!/bin/sh
# verdictgate pre-commit
if command -v verdictgate >/dev/null 2>&1; then
  exec verdictgate check --strict
fi
exec npx --offline --yes verdictgate@0.1.0 check --strict
