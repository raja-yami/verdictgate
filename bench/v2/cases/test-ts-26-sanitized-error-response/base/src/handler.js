export async function handleQuery(run, logger) {
  const rows = await run();
  return { status: 200, body: { rows } };
}
