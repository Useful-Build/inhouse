/** More threads than this gain little, and a laptop needs the rest for the page. */
const MOST = 4

/** Threads need shared memory, which the browser gives only to an isolated page (public/_headers). Others get one. The page and its worker get the same answer. */
export const modelThreads = (): number => (globalThis.crossOriginIsolated ? Math.min(MOST, navigator.hardwareConcurrency) : 1)

/**
 * Whether the model is quick enough to transcribe ahead. Its first step can't be stopped, so on fewer threads a guess that
 * went out of date holds up the real text for seconds.
 */
export const canGuessAhead = (): boolean => modelThreads() === MOST
