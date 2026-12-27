const TASK_MS = 200
const PROBE_REFERENCE_MS = 12.5
const MAX_SLOWNESS = 4

/** Beyond the calibrated range the runner can't distinguish a stall from contention. */
export function judgeStall(probeMs: number) {
  const slowness = Math.max(1, probeMs / PROBE_REFERENCE_MS)
  return {
    slowness,
    ceiling: slowness > MAX_SLOWNESS ? null : Math.round(TASK_MS * slowness),
  }
}
