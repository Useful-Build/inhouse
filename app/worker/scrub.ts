// Scrubbing for client error reports. Shared: the client scrubs before it sends, the Worker again before it logs
// (a report can come from anything that can POST, not only our client).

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

export interface ClientErrorReport {
  message: string
  stack: string
  url: string
  release: string
  kind: ReportKind | 'unknown'
  /** Set only on reports raised by the `?demo&crash=` switches, so log queries can drop them. */
  demo?: true
}

const LIMITS = { message: 500, stack: 4000, url: 300, release: 64 } as const

// Any scheme with an authority (https:, wss:, chrome-extension:, file:), and blob: URLs around one.
const URL_IN_TEXT = /\b(?:blob:)?[a-z][a-z0-9+.-]{0,30}:\/\/[^\s"'<>()]+/gi
// Bounded parts, so a long run of word characters costs linear time, not quadratic (RFC 5321 caps: 64 and 63).
// Measured: scrubText on an 8 KB worst case (word runs, `a.` runs, `@` runs) under 4 ms in Node 24, was ~38 ms.
const EMAIL = /[\w.+%-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63})+/g
// key=value or key: value where the key names a credential.
const SECRET_PAIR = /\b(token|access_token|id_token|api[_-]?key|key|secret|password|passwd|pwd|auth|authorization|session|sig|signature|code)\b(\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s&,;]+)/gi
const BEARER = /\b(bearer|basic)\s+[\w.~+/=-]+/gi
const JWT = /\beyJ[\w-]+\.[\w-]+(?:\.[\w-]+)?/g
// A long run of token characters; `looksLikeToken` decides. Asset hashes are shorter.
const LONG_RUN = /\b[A-Za-z0-9_-]{24,}={0,2}/g

/**
 * A credential-shaped run (API keys, hex digests, base64 session ids), not a long identifier like
 * `handleSettingsTabChange`: hex only, or letters mixed with digits (3 or more of each, or upper, lower and a digit).
 */
function looksLikeToken(run: string): boolean {
  if (/^[0-9a-f]+$/i.test(run) || run.endsWith('=')) return true
  const digits = run.replace(/\D/g, '').length
  const letters = run.replace(/[^A-Za-z]/g, '').length
  return (digits >= 3 && letters >= 3) || (digits > 0 && /[a-z]/.test(run) && /[A-Z]/.test(run))
}

/**
 * A URL without its query string and hash, a file: URL as just its file name, a blob: URL with its inner URL
 * stripped; anything that doesn't parse becomes `[url]`.
 */
export function stripUrl(raw: string): string {
  try {
    const u = new URL(raw)
    if (u.protocol === 'blob:') return 'blob:' + stripUrl(u.pathname)
    if (u.protocol === 'file:') return 'file://…/' + (u.pathname.split('/').pop() ?? '')
    return `${u.protocol}//${u.host}${u.pathname}`
  } catch {
    return '[url]'
  }
}

/** Removes query strings, hashes, emails and anything that looks like a credential from free text. */
export function scrubText(text: string): string {
  return text
    .replace(URL_IN_TEXT, m => stripUrl(m))
    .replace(EMAIL, '[email]')
    .replace(JWT, '[token]')
    .replace(BEARER, (_m, scheme: string) => `${scheme} [token]`)
    .replace(SECRET_PAIR, (_m, key: string, sep: string) => `${key}${sep}[token]`)
    .replace(LONG_RUN, m => (looksLikeToken(m) ? '[token]' : m))
}

const cap = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)
const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** A report with every field a capped, scrubbed string. Takes anything (a parsed request body included). */
export function scrubReport(input: unknown): ClientErrorReport {
  const o = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const kind = str(o.kind)
  return {
    // Cap first so the patterns never run over a huge string, then again after (a replacement can lengthen it).
    message: cap(scrubText(cap(str(o.message), LIMITS.message * 2)), LIMITS.message),
    stack: cap(scrubText(cap(str(o.stack), LIMITS.stack * 2)), LIMITS.stack),
    url: cap(o.url ? stripUrl(str(o.url)) : '', LIMITS.url),
    release: cap(str(o.release).replace(/[^\w.-]/g, ''), LIMITS.release),
    kind: (REPORT_KINDS as readonly string[]).includes(kind) ? (kind as ReportKind) : 'unknown',
    ...(o.demo === true ? { demo: true as const } : {}),
  }
}
