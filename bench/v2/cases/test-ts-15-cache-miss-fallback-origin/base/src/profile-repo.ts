export interface Store {
  get(id: string): Promise<string | null>;
}

export async function loadProfile(id: string, _cache: Store, db: Store): Promise<string | null> {
  return await db.get(id);
}
