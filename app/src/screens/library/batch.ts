// How many files one Delete or Restore may name: the client refuses a request for more (`libraryWrite`) and the server's
// schema does too, so the Select bar stops the pick short of a refusal.
export const BATCH_MAX = 100

/** The Select bar's status line: how many are picked, and the limit once it's passed. */
export function pickStatus(n: number): string {
  if (n === 0) return 'Select files'
  return n > BATCH_MAX ? `${n} selected, ${BATCH_MAX} at most` : `${n} selected`
}
