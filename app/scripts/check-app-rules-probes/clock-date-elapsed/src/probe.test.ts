export async function probe(run: () => Promise<void>) {
  const started = Date.now()
  await run()
  return Date.now() - started < 1000
}
