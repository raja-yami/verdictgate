export async function dispatchWebhook(url, body, post) {
  return post(url, body);
}
