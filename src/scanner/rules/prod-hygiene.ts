export const mock =
  /\b(?:const|let|var|return)\s+(?:mock|fake|dummy)\w*|\b(?:mock|fake|dummy)\w*\s*=\s*[\[{]/i;
export const debug = /\bconsole\.(?:debug|log|trace)\s*\(/;
export const todo = /\b(?:TODO|FIXME)\b/i;
