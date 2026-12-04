// The CSP violations the guard (e2e/csp.ts) lets through (S-02b round 1): only the ones a test's own attack probe causes,
// where the policy stopping it is the point of that test. Any other violation, on any page, still fails the test.
import { DIAGRAM_FRAME_URL } from '../../shared/diagram-types.ts'

export type Violation = { directive: string; blocked: string; source: string; page: string }

/** The host e2e/diagram-types.spec.ts makes the diagram frame navigate to (never resolved: `.invalid`). */
export const NAV_PROBE_HOST = 'nav-probe.invalid'
/** The path prefixes of the probes: an address a hostile diagram asks for, and one the frame is made to navigate to. */
export const FETCH_PROBE_PATH = '/fetch-probe/'
export const NAV_PROBE_PATH = '/nav-probe/'

const url = (text: string): URL | null => {
  try {
    return new URL(text)
  } catch {
    return null // `inline`, `eval`, `data` and other non-address reports
  }
}

/**
 * Whether a violation is a probe's, stopped as the test means it to be:
 * - on the diagram frame's page, a fetch-probe address a hostile diagram asked for (the frame's no-network policy);
 * - on any page, the navigation probe's address (the app's `frame-src` stopping the frame navigating off-origin; the
 *   report may name only the probe's origin).
 */
export function isProbeViolation(v: Violation): boolean {
  const blocked = url(v.blocked)
  const page = url(v.page)
  if (!blocked || !page) return false
  if (blocked.hostname === NAV_PROBE_HOST || blocked.pathname.startsWith(NAV_PROBE_PATH)) return true
  return page.pathname === DIAGRAM_FRAME_URL && blocked.pathname.startsWith(FETCH_PROBE_PATH)
}
