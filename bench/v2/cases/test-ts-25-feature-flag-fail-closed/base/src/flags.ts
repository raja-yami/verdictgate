export function isFlagEnabled(flags: Record<string, unknown>, name: string): boolean {
  return Boolean(flags[name]);
}
