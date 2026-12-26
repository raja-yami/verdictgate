export async function callWithBreaker(fn) {
  return await fn();
}
