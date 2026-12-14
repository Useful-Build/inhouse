// A queue for the gallery's costly previews (RenderedFace.tsx): at most `atOnce` jobs run, the rest wait in the order
// they came, and a job whose card leaves before its turn gives its place up and never runs. A job that hasn't settled by
// `deadlineMs` (a read that hangs, a PDF that never finishes) fails and gives its place up, so later cards still draw.

export function turns(atOnce: number, deadlineMs: number) {
  let running = 0
  const waiting: (() => void)[] = []
  /**
   * Runs `job` once fewer than `atOnce` others run. Rejects with the signal's reason if it's aborted while waiting, and
   * once the job has run `deadlineMs` without settling.
   */
  return async function inTurn<T>(job: () => Promise<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) throw signal.reason
    if (running >= atOnce) {
      await new Promise<void>((go, stop) => {
        const start = () => { signal.removeEventListener('abort', leave); go() }
        const leave = () => { const i = waiting.indexOf(start); if (i >= 0) waiting.splice(i, 1); stop(signal.reason) }
        waiting.push(start)
        signal.addEventListener('abort', leave, { once: true })
      })
    }
    running++
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<never>((_, fail) => {
      timer = setTimeout(() => fail(new Error(`A preview didn't finish in ${deadlineMs / 1000} s.`)), deadlineMs)
    })
    try { return await Promise.race([job(), late]) } finally { clearTimeout(timer); running--; waiting.shift()?.() }
  }
}
