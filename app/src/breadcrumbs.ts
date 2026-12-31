// What a client error report says about the session before it: the last few things that happened, as kinds, ids, codes
// and times. Never a message, a prompt, a file name or a title, so a report can leave the browser without content. The
// worker's schema (worker/client-error-schema.ts) refuses anything else.
import type { Crumb, CrumbKind, ReportTrace } from '../worker/report-words.ts'
import { CRUMBS_MAX, slug } from '../worker/report-words.ts'
import { SETTINGS_PAGES } from './screens/settings/menu'
import { PAGE_SLUG } from './shell/page-slug'

const ring: Crumb[] = []
let requestId: string | undefined

/** Records one thing that happened. The ring keeps the last CRUMBS_MAX. */
export function crumb(k: CrumbKind, f: { id?: string; n?: number; p?: string } = {}): void {
  // An empty id or path would fail the Worker's patterns and take the whole report with it, so it is left out.
  ring.push({
    k, t: Date.now(),
    ...(f.id ? { id: slug(f.id) } : {}),
    ...(f.n !== undefined ? { n: f.n } : {}),
    ...(f.p ? { p: f.p } : {}),
  })
  if (ring.length > CRUMBS_MAX) ring.shift()
}

/** The `X-Request-Id` of the latest `/api` answer, so a report can be matched to the server's trace of that request. */
export function noteRequestId(id: string | null): void {
  if (id !== null && id !== '') requestId = slug(id)
}

/** The static words of the `/api` route table (server/routes.ts); breadcrumbs.test.ts fails when a route brings a word that isn't here. */
export const API_WORDS = [
  'about', 'actions', 'active', 'activity', 'alarm', 'answer', 'api', 'approved', 'aside', 'attachments', 'audit', 'available', 'brand',
  'callback', 'cancel', 'ceiling', 'channels', 'chats', 'check', 'client-error', 'close', 'connect', 'connections', 'credential',
  'data-access', 'delete', 'detect', 'dictation', 'disconnect', 'download', 'draft', 'drain', 'enabled', 'events', 'export', 'export.csv', 'files', 'fix',
  'forgotten', 'health', 'icon', 'interrupt', 'invites', 'items', 'job', 'jobs', 'library', 'link', 'logo', 'me', 'members', 'memory', 'model', 'models',
  'notifications', 'notify', 'opened', 'ops', 'pause', 'paused', 'permissions', 'personal', 'photo', 'pin', 'preview', 'privacy-requests', 'proposals', 'purge',
  'questions', 'read', 'remove', 'reset', 'resolve', 'restore', 'results', 'resume', 'revive', 'role', 'routines', 'rules', 'run', 'runs', 'session',
  'settings', 'sharing', 'shopify', 'signin', 'skills', 'slack', 'socket', 'start', 'stop', 'tasks', 'technical', 'test-fakes', 'title',
  'today', 'tools', 'traces', 'trusted', 'turns', 'undo', 'uploads', 'usage', 'waiting', 'warmup', 'withdraw',
]
// The words of the app's own hash routes: its pages, its settings tabs, and the fixed names a chat, tools or memory route can take.
// A tool, skill, connection or file named by a person is none of these, so it shows as `:id` however it is spelled.
const ROUTE_WORDS: ReadonlySet<string> = new Set([
  ...API_WORDS, ...Object.values(PAGE_SLUG), ...SETTINGS_PAGES.map(p => p.id), 'all', 'new', 'connect', 'you',
])

/**
 * A path or hash with every segment that isn't one of our own route words shown as `:id` (`/api/chats/c_9f2/turns` is
 * `/api/chats/:id/turns`; `#/skills/acme-q3-launch` is `#/skills/:id`), and without its query. Ids, titles, file names
 * and the names people give skills and tools never pass.
 */
export function template(raw: string): string {
  const [path = ''] = raw.split('?')
  return path.split('/').map(s => (s === '' || s === '#' || ROUTE_WORDS.has(s) ? s : ':id')).join('/').slice(0, 100)
}

let lastRoute = ''
/** The app moved to `hash`: one crumb per change of template, so a tidy of the same place adds nothing. */
export function noteRoute(hash: string): void {
  const p = template(hash || '#/') || '#/'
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
