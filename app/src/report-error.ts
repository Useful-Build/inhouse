// Client error reports to the Worker (`POST /api/client-error`, worker/index.ts), which logs them to Workers Logs. Each
// report's context is read here when the error happens; the limits, the scrub and the send (report-send.ts) load on the
// first report, so they stay out of the page's first load.
import type { ReportKind } from '../worker/report-words.ts'
import { noteRoute, traceOf } from './breadcrumbs'
import { demoEnabled } from './shell/demo'

type Sender = typeof import('./report-send')
let sender: Promise<Sender> | null = null
/** report-send.ts, loaded once. A failed load (a deploy replaced the chunk, the network dropped) is tried again next time. */
function loadSender(): Promise<Sender> {
  sender ??= import('./report-send').catch((e: unknown) => { sender = null; throw e })
  return sender
}

/** An error's own `code` (an `AgentError`'s), when it has one. */
const codeOf = (value: unknown): string | undefined =>
  typeof value === 'object' && value !== null && typeof (value as { code?: unknown }).code === 'string' ? (value as { code: string }).code : undefined

/** `logFailure`'s words as a label: lower-case words joined by hyphens, so the Worker can log it as a slug. */
const labelOf = (what: string): string => what.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

/**
 * Reports one error with the session's context (the last request id, the route, the last breadcrumbs), read now, as they
 * are at the error. The scrub, the limits (the same error once, one per kind a minute, 10 a page load) and the send load
 * on the first report (report-send.ts). `what` names a failure in words of our own code (`logFailure`'s).
 */
export function reportError(kind: ReportKind, value: unknown, what?: string): void {
  // Under Node (the unit tests, the contract suite) there is no page to report from.
  if (typeof location === 'undefined') return
  const code = codeOf(value)
  const report = {
    kind, value, at: Date.now(), url: location.href,
    // Reports from the E2E demo switches are flagged, so log queries can drop them.
    demo: demoCrash() !== null,
    trace: traceOf({ ...(what ? { label: labelOf(what) } : {}), ...(code ? { code } : {}) }),
  }
  void loadSender().then(m => m.sendReport(report), (e: unknown) => console.warn('Inhouse: could not load the error report sender.', e))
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
