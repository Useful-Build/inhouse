// A connected tool's icon, fetched from addresses its server chose: the icons its handshake declares, then
// `/favicon.ico` on the MCP endpoint's host and on its parent names, then on its sign-in's host (GitHub's endpoint host
// has no site of its own; its sign-in is on github.com). That makes each request a trust boundary, so:
// - every hop goes through the sender with no binding (send.ts): https only, a public address (the static check, then
//   DNS) on every hop, never a credential, a cookie or a forwarding header (none is ever given to it here), and
//   `redirect: 'manual'`; a redirect is followed here, at most MAX_REDIRECTS times, each hop checked the same way;
// - each candidate has its own deadline and the whole attempt one more; the body is read through a counting reader to a
//   cap (a `Content-Length` is never believed), and only a 200 is read at all;
// - the type comes from the bytes' magic numbers, never from a header or the server's word: PNG, JPEG, WebP, GIF or
//   ICO. Anything else, SVG included (it can carry script), is refused;
// - it never throws: no icon is an ordinary answer (null).
// Nothing here logs an address: a refused or failed candidate is simply the next one's turn.
import { addressVerdict } from '../../server/egress/ip'
import { hostOf } from './destinations'
import type { GuardedSend } from './send'

export const ICON_TYPES = ['png', 'jpeg', 'webp', 'gif', 'ico'] as const
export type IconType = typeof ICON_TYPES[number]

/** The content type each kept icon is served with (the product's icon route pins it from this). */
export const ICON_MIME: Readonly<Record<IconType, string>> = { png: 'image/png', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', ico: 'image/x-icon' }

export const ICON_LIMITS = { perCandidateMs: 5_000, totalMs: 10_000, maxBytes: 64 * 1024, maxRedirects: 2 } as const
export type IconLimits = { perCandidateMs: number; totalMs: number; maxBytes: number; maxRedirects: number }

const startsWith = (b: Uint8Array, sig: readonly number[], at = 0) => b.length >= at + sig.length && sig.every((v, i) => b[at + i] === v)
const ascii = (s: string) => [...s].map(c => c.charCodeAt(0))

/** The image type its first bytes prove, or null (anything else, SVG and HTML included). */
export function sniffIcon(b: Uint8Array): IconType | null {
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'png'
  if (startsWith(b, [0xff, 0xd8, 0xff])) return 'jpeg'
  if (startsWith(b, ascii('GIF87a')) || startsWith(b, ascii('GIF89a'))) return 'gif'
  if (startsWith(b, ascii('RIFF')) && startsWith(b, ascii('WEBP'), 8)) return 'webp'
  // ICONDIR: reserved 0, type 1 (an icon), at least one entry, and room for that entry's 16-byte directory record.
  if (startsWith(b, [0x00, 0x00, 0x01, 0x00]) && b.length >= 22 && (b[4]! | (b[5]! << 8)) >= 1) return 'ico'
  return null
}

/**
 * Shared hosting suffixes: a name under one of these belongs to one of the platform's customers, so a parent name at or
 * under the suffix wears the platform's icon (or another customer's), never the tool's.
 */
export const SHARED_SUFFIXES: readonly string[] = [
  'workers.dev', 'pages.dev', 'vercel.app', 'netlify.app', 'herokuapp.com', 'fly.dev', 'onrender.com', 'railway.app', 'azurewebsites.net', 'azurecontainerapps.io', 'run.app',
  'cloudfunctions.net', 'amazonaws.com', 'on.aws', 'ngrok.io', 'ngrok-free.app', 'ngrok.app', 'trycloudflare.com', 'github.io', 'replit.app', 'supabase.co', 'deno.dev', 'glitch.me',
  'smithery.ai', 'modal.run', 'firebaseapp.com', 'web.app',
]

/** A two-label registry suffix such as `co.uk` or `com.au`: never a tool's own site. */
const registrySuffix = (name: string) => /^(?:co|com|net|org|gov|edu|ac)\.[a-z]{2}$/.test(name)
const under = (list: readonly string[], name: string) => list.some(s => name === s || name.endsWith(`.${s}`))
const underShared = (name: string) => under(SHARED_SUFFIXES, name)

/**
 * Sign-in services many tools share: a sign-in hosted on one of these (or on a shared hosting suffix) wears that
 * service's icon, never the tool's, so a sign-in's host under one is never looked at.
 */
export const SHARED_SIGN_INS: readonly string[] = [
  'auth0.com', 'okta.com', 'oktapreview.com', 'stytch.com', 'workos.com', 'authkit.app', 'clerk.dev', 'accounts.dev', 'descope.com', 'kinde.com',
  'frontegg.com', 'logto.app', 'zitadel.cloud', 'onelogin.com', 'b2clogin.com', 'microsoftonline.com', 'live.com', 'amazoncognito.com',
  'google.com', 'googleapis.com', 'apple.com', 'facebook.com', 'cloudflareaccess.com',
]

/**
 * Where to look, in order: the declared icons, `/favicon.ico` on the endpoint's host, then on each parent name (the first
 * label dropped while two or more remain), stopping before a parent that is or sits under a shared hosting suffix, or is
 * a registry suffix. An address literal has no parents. Last, when the connection signs in (`issuer`): the same on the
 * sign-in's host, unless that host is a shared one (SHARED_SIGN_INS, a shared hosting suffix). Empty when the endpoint
 * doesn't parse.
 */
export function iconCandidates(endpoint: string, declared: readonly string[], issuer?: string): string[] {
  let host: string
  try {
    host = hostOf(new URL(endpoint))
  } catch {
    return []
  }
  const out = [...declared]
  const add = (h: string) => {
    const url = `https://${h.includes(':') ? `[${h}]` : h}/favicon.ico`
    if (!out.includes(url)) out.push(url)
  }
  /** The host, then each parent name that could be the tool's own site. */
  const climb = (from: string) => {
    add(from)
    if (addressVerdict(from) !== null) return
    const labels = from.split('.')
    while (labels.length > 2) {
      labels.shift()
      const parent = labels.join('.')
      if (underShared(parent) || registrySuffix(parent)) break
      add(parent)
    }
  }
  climb(host)
  let signIn: string | null = null
  try {
    signIn = issuer === undefined ? null : hostOf(new URL(issuer))
  } catch {
    signIn = null
  }
  if (signIn !== null && addressVerdict(signIn) === null && !underShared(signIn) && !under(SHARED_SIGN_INS, signIn) && !registrySuffix(signIn)) climb(signIn)
  return out
}

/** A body read to at most `maxBytes`, or null past it, on a read error or when `signal` aborts first. */
async function cappedBytes(res: Response, maxBytes: number, signal: AbortSignal): Promise<Uint8Array | null> {
  if (res.body === null) return new Uint8Array(0)
  const reader = res.body.getReader()
  const aborted = new Promise<null>(resolve => {
    if (signal.aborted) resolve(null)
    signal.addEventListener('abort', () => resolve(null), { once: true })
  })
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const next = await Promise.race([reader.read(), aborted])
      if (next === null) return null
      if (next.done) break
      total += next.value.byteLength
      if (total > maxBytes) return null
      chunks.push(next.value)
    }
  } catch {
    return null
  } finally {
    reader.cancel().catch(() => undefined)
  }
  const all = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    all.set(c, at)
    at += c.byteLength
  }
  return all
}

const REDIRECTS = new Set([301, 302, 303, 307, 308])

/** One candidate: its hops (at most `maxRedirects` redirects, each through the guarded sender), then the body. */
async function fetchOne(send: GuardedSend, start: string, limits: IconLimits, signal: AbortSignal): Promise<{ type: IconType; bytes: Uint8Array } | null> {
  let url = start
  for (let hop = 0; hop <= limits.maxRedirects; hop++) {
    const sent = await send({ purpose: 'metadata', url, cls: 'none', method: 'GET', headers: { accept: 'image/*' }, signal })
    if (!sent.ok) return null
    const res = sent.response
    if (REDIRECTS.has(res.status)) {
      const location = res.headers.get('location')
      res.body?.cancel().catch(() => undefined)
      if (location === null) return null
      try {
        url = new URL(location, url).href
      } catch {
        return null
      }
      continue
    }
    if (res.status !== 200) {
      res.body?.cancel().catch(() => undefined)
      return null
    }
    const bytes = await cappedBytes(res, limits.maxBytes, signal)
    if (bytes === null) return null
    const type = sniffIcon(bytes)
    return type === null ? null : { type, bytes }
  }
  return null
}

/**
 * The first candidate that answers an image, or null. `send` must be the sender with no binding (send.ts): it is what
 * holds every hop to https and a public address. The whole attempt stops at `totalMs`; each candidate at
 * `perCandidateMs`. Never throws.
 */
export async function fetchIcon(send: GuardedSend, candidates: readonly string[], limits: IconLimits = ICON_LIMITS): Promise<{ type: IconType; bytes: Uint8Array } | null> {
  const whole = new AbortController()
  const wholeTimer = setTimeout(() => whole.abort(new DOMException('icon deadline', 'TimeoutError')), limits.totalMs)
  try {
    for (const url of candidates) {
      if (whole.signal.aborted) return null
      const one = new AbortController()
      const onWhole = () => one.abort(whole.signal.reason)
      whole.signal.addEventListener('abort', onWhole, { once: true })
      const timer = setTimeout(() => one.abort(new DOMException('icon candidate deadline', 'TimeoutError')), limits.perCandidateMs)
      const aborted = new Promise<null>(resolve => one.signal.addEventListener('abort', () => resolve(null), { once: true }))
      try {
        // Raced against the deadline, so an upstream that ignores its signal still can't hold the attempt.
        const found = await Promise.race([fetchOne(send, url, limits, one.signal), aborted])
        if (found !== null) return found
      } catch {
        // A thrown hop is this candidate's failure only.
      } finally {
        clearTimeout(timer)
        whole.signal.removeEventListener('abort', onWhole)
        // A candidate that lost the race stops here, so none of its hops leaves after the next one starts.
        one.abort()
      }
    }
    return null
  } finally {
    clearTimeout(wholeTimer)
  }
}
