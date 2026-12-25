export const hidden =
  /\bcatch\s*(?:\([^)]*\))?\s*\{\s*(?:void\s+)?(?!throw\b|return\b)[\w$]+\s*;?\s*\}|\bcatch\s*(?:\([^)]*\))?\s*\{\s*(?:return\s*(?:\[\s*\]|\{\s*\}|null|undefined|false)?\s*;?\s*)?\}|\bexcept\b[^:]*:\s*(?:pass\b|continue\b|return\s*(?:\[\]|None))|\.catch\s*\(\s*(?:\([^)]*\)\s*=>|function\s*\([^)]*\))\s*\{\s*\}\s*\)/;
