// What a client error report says about the session before it: the last few things that happened, as kinds, ids, codes
// and times. Never a message, a prompt, a file name or a title, so a report can leave the browser without content. The
// worker's schema (worker/client-error-schema.ts) refuses anything else.
import type { Crumb, CrumbKind, ReportTrace } from '../worker/scrub.ts'
import { CRUMBS_MAX, slug } from '../worker/scrub.ts'

const ring: Crumb[] = []
let requestId: string | undefined

/** Records one thing that happened. The ring keeps the last CRUMBS_MAX. */
export function crumb(k: CrumbKind, f: { id?: string; n?: number; p?: string } = {}): void {
  ring.push({
    k, t: Date.now(),
    ...(f.id !== undefined ? { id: slug(f.id) } : {}),
    ...(f.n !== undefined ? { n: f.n } : {}),
    ...(f.p !== undefined ? { p: f.p } : {}),
  })
  if (ring.length > CRUMBS_MAX) ring.shift()
}

/** The `X-Request-Id` of the latest `/api` answer, so a report can be matched to the server's trace of that request. */
export function noteRequestId(id: string | null): void {
  if (id !== null && id !== '') requestId = slug(id)
}

/**
 * A path or hash with every segment that isn't a plain lower-case word shown as `:id` (`/api/chats/c_9f2/turns` is
 * `/api/chats/:id/turns`; `#/chats/c_9f2` is `#/chats/:id`), and without its query. Ids, titles and file names never pass.
 */
export function template(raw: string): string {
  const [path = ''] = raw.split('?')
  return path.split('/').map(s => (s === '' || s === '#' || /^#?[a-z][a-z-]{0,30}$/.test(s) ? s : ':id')).join('/').slice(0, 100)
}

let lastRoute = ''
/** The app moved to `hash`: one crumb per change of template, so a tidy of the same place adds nothing. */
export function noteRoute(hash: string): void {
  const p = template(hash)
  if (p === lastRoute) return
  lastRoute = p
  crumb('route', { p })
}

/** The context a report carries: where the page is, the last request it saw and what it did last. */
export function traceOf(f: { label?: string; code?: string } = {}): ReportTrace {
  return {
    ...(requestId !== undefined ? { req: requestId } : {}),
    route: template(location.hash || '#/') || '#/',
    ...(f.label ? { label: slug(f.label) } : {}),
    ...(f.code ? { code: slug(f.code) } : {}),
    crumbs: [...ring],
  }
}

/** Starts over: the unit tests' only caller. */
export function resetBreadcrumbs(): void {
  ring.length = 0
  requestId = undefined
  lastRoute = ''
}
