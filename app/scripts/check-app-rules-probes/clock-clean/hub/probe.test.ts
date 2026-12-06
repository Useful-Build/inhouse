// A timestamp and a time in the past are fine; performance.now() in a comment is too.
const MIN = 60_000
export const at = { nowMs: Date.now(), past: Date.now() - MIN, older: Date.now() - 1000 }
export const note = 'performance.now() named in a string'
