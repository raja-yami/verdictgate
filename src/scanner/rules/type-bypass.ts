export const suppression =
  /@ts-(?:ignore|nocheck|expect-error)|(?:type|pyright):\s*ignore|\bnoqa\b|eslint-disable/;
export const cast = /\bas\s+(?:any\b|unknown\s+as\s+\w)/;
