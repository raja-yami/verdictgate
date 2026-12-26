export type LoadResult =
  | { ok: true; data: string }
  | { ok: false; error: string };

export async function loadConfig(read: () => Promise<string>): Promise<LoadResult> {
  const data = await read();
  return { ok: true, data };
}
