/** The only `routines` details a planted failed run leaves (server/routines/signal.ts). */
const FAILED_RUNS = /^\d+ (last run failed|failed 2\+ times in 24h)$/

type Signal = { name: string; ok: boolean; detail?: string }

/**
 * The api specs share one database and some plant a failed routine run in it, so `/api/health` may answer 503 with
 * `routines` red for that. Null when that is the only red; otherwise why not: a stalled scheduler, a missed system
 * routine, an overdue run or an alarm is a real failure.
 */
export function onlyRoutinesRed(json: unknown): string | null {
  const signals = (json as { signals?: Signal[] } | undefined)?.signals
  if (!Array.isArray(signals)) return 'the body names no signals'
  const red = signals.filter(s => !s.ok)
  const excused = (s: Signal) => s.name === 'routines' && s.detail !== undefined && s.detail.split(', ').every(part => FAILED_RUNS.test(part))
  if (red.length > 0 && red.every(excused)) return null
  return `red: ${red.map(s => (s.detail === undefined ? s.name : `${s.name} (${s.detail})`)).join(', ') || 'none'}`
}
