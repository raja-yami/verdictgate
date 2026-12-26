export async function fetchInvoices(load: () => Promise<string[]>): Promise<string[]> {
  return await load();
}
