export const debug = /\bconsole\.(?:debug|log|trace)\s*\(/;
export const todo = /\b(?:TODO|FIXME)\b/i;
export const mock =
  /\b(?:mock|fake|dummy)\w*\s*=\s*(?:[\[{]|""|\d+\b|true\b|false\b|null\b)/i;
