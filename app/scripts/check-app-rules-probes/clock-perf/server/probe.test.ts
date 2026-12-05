export function probe(run: () => void) {
  const t0 = performance.now()
  run()
  return performance.now() - t0 < 1000
}
