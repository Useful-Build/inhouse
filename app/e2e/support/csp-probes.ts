// The CSP violations the guard (e2e/csp.ts) lets through (S-02b round 1): only the ones a test's own attack probe causes,
// where the policy stopping it is the point of that test. Any other violation, on any page, still fails the test.
import { DIAGRAM_FRAME_SCRIPT, DIAGRAM_WRAPPER_PAGE } from '../../shared/diagram-types.ts'

export type Violation = { directive: string; blocked: string; source: string; page: string }

/** The host e2e/diagram-types.spec.ts makes the diagram frame navigate to (never resolved: `.invalid`). */
export const NAV_PROBE_HOST = 'nav-probe.invalid'
/**
 * The path prefixes of the probes: an address a hostile diagram asks for (`/fetch-probe/`, and the `/hostile-` style
 * addresses the hostile-figure tests write in a classDef), and one the frame is made to navigate to.
 */
export const FETCH_PROBE_PATH = '/fetch-probe/'
export const HOSTILE_PROBE_PATH = '/hostile-'
export const NAV_PROBE_PATH = '/nav-probe/'
/**
 * Round 4: the query a test puts on the diagram frame's own script address when it makes the frame ask for that script
 * again with data in the address (`/diagram-frame.js?fetch-probe=...`), which the frame's locked page refuses.
 */
export const SCRIPT_PROBE_PARAM = 'fetch-probe'
/** The page the diagram frame's drawing page reports from: it is srcdoc, and the app's own pages never are. */
export const FRAME_PAGE = 'about:srcdoc'
/**
 * P6: the other page a probe test (e2e/diagram-engines.spec.ts) makes inside the drawing frame: the empty about:blank one,
 * which takes the frame's policies. The app never makes one.
 */
export const FRAME_CHILD_PAGE = 'about:blank'

/** The diagram frame's wrapper page, by its exact address (any origin: the guard doesn't know the app's). */
const isWrapperPage = (page: string) => {
  const at = url(page)
  return at !== null && at.pathname === DIAGRAM_WRAPPER_PAGE && at.search === '' && at.hash === ''
}

const url = (text: string): URL | null => {
  try {
    return new URL(text)
  } catch {
    return null // `inline`, `eval`, `data` and other non-address reports
  }
}

/**
 * Whether a violation is a probe's, stopped as the test means it to be (round 3: only probe addresses, and only on the
 * diagram frame's own pages): a fetch or hostile-style address a hostile diagram asked for (the frame's no-network
 * policy), or the navigation probe's address (the wrapper's `frame-src 'none'` refusing the frame's navigation; the
 * report may name only the probe's origin). The same address stopped on the app's page fails the test: that would mean a
 * figure reached the app with an address in it, or the app itself navigated. Round 4: and the frame's own script asked
 * for again with the probe's query (SCRIPT_PROBE_PARAM), which its locked page refuses; without that query it is not a
 * probe (the frame's script itself was refused, so no diagram would draw).
 */
export function isProbeViolation(v: Violation): boolean {
  const blocked = url(v.blocked)
  if (!blocked) return false
  // P6: the wrapper is a page at its own address (DIAGRAM_WRAPPER_PAGE), and its `frame-src 'none'` is what refuses the
  // drawing frame's navigation, so that refusal is reported there. Only that: the navigation probe, by frame-src.
  if (isWrapperPage(v.page)) return v.directive === 'frame-src' && (blocked.hostname === NAV_PROBE_HOST || blocked.pathname.startsWith(NAV_PROBE_PATH))
  if (v.page !== FRAME_PAGE && v.page !== FRAME_CHILD_PAGE) return false
  if (blocked.hostname === NAV_PROBE_HOST) return true
  if (blocked.pathname === DIAGRAM_FRAME_SCRIPT && blocked.searchParams.has(SCRIPT_PROBE_PARAM)) return true
  return [FETCH_PROBE_PATH, HOSTILE_PROBE_PATH, NAV_PROBE_PATH].some(path => blocked.pathname.startsWith(path))
}
