export const debug = /\bconsole\.(?:debug|log|trace)\s*\(/;
export const todo = /\b(?:TODO|FIXME)\b/i;
export const mock =
  /\b(?:(?:mock|fake|stub|dummy)(?:[A-Z_]\w*)?|\w+(?:Mock|Fake|Stub|Dummy|_mock|_fake|_stub|_dummy))\s*=\s*(?:[\[{]|(?:async\s+)?(?:function\b|\([^)]*\)\s*=>))/;
