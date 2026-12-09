// The part of a client error report that loads on the first report, not with the page: the limits, the scrub
// (worker/scrub.ts, the same rules the Worker runs) and the send. report-error.ts reads each report's context when the
// error happens and hands it here, in order.
import type { ReportKind, ReportTrace } from '../worker/scrub.ts'
import { scrubReport } from '../worker/scrub.ts'

declare const __RELEASE_SHA__: string

const ENDPOINT = '/api/client-error'
/** At most this many reports per page load, and one per kind in this many ms: a loop of failures costs a few requests, not a flood. */
const MAX_PER_LOAD = 10
const KIND_GAP_MS = 60_000

/** Whether a report of `kind` may go now: one per kind per minute, MAX_PER_LOAD in all. The clock is a parameter so a test can move it. */
export function createReportLimit(now: () => number = Date.now) {
  const last = new Map<ReportKind, number>()
  let total = 0
  return (kind: ReportKind): boolean => {
    const t = now()
    if (total >= MAX_PER_LOAD || t - (last.get(kind) ?? -Infinity) < KIND_GAP_MS) return false
    total++
    last.set(kind, t)
    return true
  }
}
// Each report is judged at the time it happened, not when this file loaded.
let at = 0
const allow = createReportLimit(() => at)
const seen = new Set<string>()

/** An Error as is, a string as the message; anything else by its type and top-level keys only, never its contents. */
function asError(kind: ReportKind, value: unknown): Error {
  if (value instanceof Error) return value
  if (typeof value === 'string') return new Error(value)
  const what = kind === 'rejection' ? 'rejection' : 'error'
  if (value === null) return new Error(`Non-Error ${what}: null`)
  if (Array.isArray(value)) return new Error(`Non-Error ${what}: array(${value.length})`)
  if (typeof value !== 'object') return new Error(`Non-Error ${what}: ${typeof value}`)
  const keys = Object.keys(value)
  const shown = keys.slice(0, 10).join(',') + (keys.length > 10 ? ',…' : '')
  return new Error(`Non-Error ${what}: object {${shown}}`)
}

/** One report as it was when it happened: what went wrong, when, on which page, and the session's context then. */
export interface PendingReport { kind: ReportKind; value: unknown; at: number; url: string; demo: boolean; trace: ReportTrace }

/** Sends one scrubbed report (`POST /api/client-error`). The same error is sent once, and the limit above holds. */
export function sendReport(r: PendingReport): void {
  const error = asError(r.kind, r.value)
  // Keyed without the kind, so an error that reaches two hooks is still sent once.
  const key = `${error.message}\n${error.stack?.split('\n', 3).join('\n') ?? ''}`
  at = r.at
  if (seen.has(key) || !allow(r.kind)) return
  seen.add(key)
  const body = JSON.stringify({
    ...scrubReport({ message: error.message, stack: error.stack ?? '', url: r.url, release: __RELEASE_SHA__, kind: r.kind, demo: r.demo }),
    trace: r.trace,
  })
  // A string body goes as text/plain, which sendBeacon always allows; the Worker parses it as JSON.
  if (navigator.sendBeacon?.(ENDPOINT, body)) return
  fetch(ENDPOINT, { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'application/json' } })
    .catch(e => console.warn('Inhouse: could not send the error report.', e))
}
