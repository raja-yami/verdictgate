export async function fetchWithRetry(fn) {
  return await fn();
}
