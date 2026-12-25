export async function probe(run: () => Promise<void>) {
  const began = Date.now()
  await run()
  const ended = Date.now()
  return ended - began < 1000
}
