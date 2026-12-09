// The words a client error report is made of, shared by the client's breadcrumbs (src/breadcrumbs.ts, in the page's
// first load), the scrub (scrub.ts) and the Worker's schema. Its own file so the first load takes these words without
// the scrub, which loads with the first report (src/report-send.ts).

// `failure`: a write or read the store logged and carried on from; `attach`: the chat socket refused to follow a run;
// `no-attach`: a run started for the open chat and nothing followed it.
export const REPORT_KINDS = ['error', 'rejection', 'boundary', 'route', 'failure', 'attach', 'no-attach'] as const
export type ReportKind = (typeof REPORT_KINDS)[number]

// What a report carries about the session before it, never content: kinds, ids, codes and times (client breadcrumbs).
export const CRUMB_KINDS = ['route', 'socket.open', 'socket.close', 'socket.error', 'run.attach', 'run.detach', 'run.started', 'refetch', 'fetch.fail'] as const
export type CrumbKind = (typeof CRUMB_KINDS)[number]
export const CRUMBS_MAX = 10
/** An id, a label or a code: word characters, dots, colons and hyphens. */
export const SLUG = /^[\w.:-]{1,64}$/
/** A route or path with its ids replaced (`#/chats/:id`, `/api/chats/:id/turns`). */
export const TEMPLATE = /^[\w/:.#-]{1,100}$/
/** `v` as a slug: other characters become `_`, cut at 64. */
export const slug = (v: string): string => v.replace(/[^\w.:-]/g, '_').slice(0, 64)

export interface Crumb {
  k: CrumbKind
  /** Epoch ms. */
  t: number
  /** A run, chat or list id. */
  id?: string
  /** A close code or an HTTP status (0: no answer). */
  n?: number
  /** A path template. */
  p?: string
}

/** The session context beside a report's error fields. */
export interface ReportTrace {
  /** The last `X-Request-Id` the page saw. */
  req?: string
  /** The page's route template. */
  route?: string
  /** A static name for what failed (`logFailure`'s words as a slug). */
  label?: string
  /** The error's code, when it has one (an `AgentError`'s). */
  code?: string
  crumbs: Crumb[]
}
