// Client error reports to the Worker (`POST /api/client-error`, worker/index.ts), which logs them to Workers Logs.
import type { ReportKind } from '../worker/scrub.ts'
import { scrubReport } from '../worker/scrub.ts'
import { noteRoute, traceOf } from './breadcrumbs'
import { demoEnabled } from './shell/demo'

/** The commit this bundle was built from (vite.config.ts `define`, from RELEASE_SHA). */
declare const __RELEASE_SHA__: string

const ENDPOINT = '/api/client-error'
/** At most this many reports per page load, and one per kind in this many ms: a loop of failures costs a few requests, not a flood. */
const MAX_PER_LOAD = 10
const KIND_GAP_MS = 60_000
const seen = new Set<string>()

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
const allow = createReportLimit()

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

/** An error's own `code` (an `AgentError`'s), when it has one. */
const codeOf = (value: unknown): string | undefined =>
  typeof value === 'object' && value !== null && typeof (value as { code?: unknown }).code === 'string' ? (value as { code: string }).code : undefined

/** `logFailure`'s words as a label: lower-case words joined by hyphens, so the Worker can log it as a slug. */
const labelOf = (what: string): string => what.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

/**
 * Sends one scrubbed report with the session's context (the last request id, the route, the last breadcrumbs). The same
 * error is sent once, and the limit above holds. `what` names a failure in words of our own code (`logFailure`'s).
 */
export function reportError(kind: ReportKind, value: unknown, what?: string): void {
  // Under Node (the unit tests, the contract suite) there is no page to report from.
  if (typeof location === 'undefined') return
  const error = asError(kind, value)
  const code = codeOf(value)
  // Keyed without the kind, so an error that reaches two hooks is still sent once.
  const key = `${error.message}\n${error.stack?.split('\n', 3).join('\n') ?? ''}`
  if (seen.has(key) || !allow(kind)) return
  seen.add(key)
  const body = JSON.stringify({
    ...scrubReport({
      message: error.message, stack: error.stack ?? '', url: location.href, release: __RELEASE_SHA__, kind,
      // Reports from the E2E demo switches are flagged, so log queries can drop them.
      demo: demoCrash() !== null,
    }),
    trace: traceOf({ ...(what ? { label: labelOf(what) } : {}), ...(code ? { code } : {}) }),
  })
  // A string body goes as text/plain, which sendBeacon always allows; the Worker parses it as JSON.
  if (navigator.sendBeacon?.(ENDPOINT, body)) return
  fetch(ENDPOINT, { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'application/json' } })
    .catch(e => console.warn('Inhouse: could not send the error report.', e))
}

/** The `window` error and unhandled rejection hooks. Call once, before the first render. */
export function installErrorReporting(): void {
  // Moves the app makes go through the hash bar; this reads the ones it didn't (a typed link, Back).
  noteRoute(location.hash)
  window.addEventListener('hashchange', () => noteRoute(location.hash))
  window.addEventListener('error', e => {
    // A ResizeObserver loop notice is the browser's, not a bug, and carries no error.
    if (!e.error && /ResizeObserver loop/.test(e.message)) return
    reportError('error', e.error ?? e.message)
  })
  window.addEventListener('unhandledrejection', e => reportError('rejection', e.reason))
  // Demo switch for the E2E specs: `?demo&crash=rejection` leaves one promise rejection unhandled.
  if (demoCrash() === 'rejection') {
    void Promise.reject(new Error('Demo rejection for qa.person@example.com with token=demo0123456789abcdefghijklmn'))
  }
}

/** `?demo&crash=screen` (a screen throws while rendering) or `?demo&crash=rejection`; null otherwise. */
export function demoCrash(): 'screen' | 'rejection' | null {
  if (!demoEnabled()) return null
  const v = new URLSearchParams(location.search).get('crash')
  return v === 'screen' || v === 'rejection' ? v : null
}
