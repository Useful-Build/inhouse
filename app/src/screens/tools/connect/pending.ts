// The connection a sign-in is for, across the trip to the tool's login page. The login's return lands on
// `/tools/mcp?connected=1` (the callback names a connector by what comes before the colon of its account id), which holds no
// slug; this page leaves the id here, in the browser's session, just before it goes, and reads it once on the way back.
// App.tsx reads it at boot, in the entry: this file imports nothing but a type, so the connect page's code stays out of
// Today's first load.
import type { VendorError } from '../../../../shared/vendor-error'

const KEY = 'inhouse.connect-pending'

/** Remembers which connection the sign-in is for. A browser that won't store it just loses the way back to the page: the Tools list shows the tool. */
export function rememberPending(id: string): void {
  try { sessionStorage.setItem(KEY, id) } catch (e) { console.warn('Inhouse: could not remember the connection across the sign-in.', e) }
}

/** Forgets it: the sign-in didn't start. */
export function forgetPending(): void {
  try { sessionStorage.removeItem(KEY) } catch (e) { console.warn('Inhouse: could not forget the connection the sign-in was for.', e) }
}

/** The slug of the connection the sign-in was for, once; null when none was remembered. */
export function takePending(): string | null {
  try {
    const id = sessionStorage.getItem(KEY)
    sessionStorage.removeItem(KEY)
    return /^mcp:([a-z][a-z0-9]{1,23})$/.exec(id ?? '')?.[1] ?? null
  } catch (e) {
    console.warn('Inhouse: could not read the connection the sign-in was for.', e)
    return null
  }
}

// A connect card in a chat (the agent's connect proposal) starts a connect too, and its sign-in comes back to that chat:
// the card's question, its chat, the connection's slug once it has one, and how the card asked (a catalog tool, which the
// card finishes in one click; an address Inhouse doesn't know, which the connect page reviews). Session state only: kept
// until the connect finishes or the card's Not now, and never trusted beyond the shape below (a chat id and question id
// only pick which card answers, and the server checks that answer is this person's to give).
const CHAT_KEY = 'inhouse.connect-chat'

export type ChatConnect = { chatId: string; questionId: string; slug: string; kind: 'catalog' } | { chatId: string; questionId: string; slug: string; kind: 'address'; address: string }

const CHAT_ID = /^[A-Za-z0-9_-]{1,64}$/
const QUESTION_ID = /^q_[A-Za-z0-9_-]{22}$/
const SLUG = /^(?:|[a-z][a-z0-9]{1,23})$/

/** Remembers the card a connect started from. */
export function rememberChatConnect(c: ChatConnect): void {
  try { sessionStorage.setItem(CHAT_KEY, JSON.stringify(c)) } catch (e) { console.warn('Inhouse: could not remember the chat the connect started from.', e) }
}

/** The card a connect started from, or null: none, or a stored value that isn't one. */
export function readChatConnect(): ChatConnect | null {
  let raw: string | null
  try { raw = sessionStorage.getItem(CHAT_KEY) } catch (e) { console.warn('Inhouse: could not read the chat the connect started from.', e); return null }
  if (raw === null) return null
  let v: unknown
  try { v = JSON.parse(raw) } catch { return null }
  if (typeof v !== 'object' || v === null) return null
  const o = v as Record<string, unknown>
  if (typeof o.chatId !== 'string' || !CHAT_ID.test(o.chatId) || typeof o.questionId !== 'string' || !QUESTION_ID.test(o.questionId) || typeof o.slug !== 'string' || !SLUG.test(o.slug)) return null
  if (o.kind === 'catalog') return { chatId: o.chatId, questionId: o.questionId, slug: o.slug, kind: 'catalog' }
  if (o.kind === 'address' && typeof o.address === 'string' && /^https:\/\/[^\s]{1,2040}$/.test(o.address)) return { chatId: o.chatId, questionId: o.questionId, slug: o.slug, kind: 'address', address: o.address }
  return null
}

/** The card a sign-in for this slug started from, or null. */
export function chatConnectFor(slug: string): ChatConnect | null {
  const c = readChatConnect()
  return c !== null && c.slug === slug ? c : null
}

/** Forgets it: the connect finished, or the card was answered. */
export function forgetChatConnect(): void {
  try { sessionStorage.removeItem(CHAT_KEY) } catch (e) { console.warn('Inhouse: could not forget the chat the connect started from.', e) }
}

// A sign-in that came back refused: the connect page it lands on says why, beside its "Sign in" step, instead of a toast
// that passes. Kept in memory for this one page load (App.tsx sets it at boot, the lazy connect page takes it).
export type ReturnRefusal = { slug: string; code: string; reason: string | null; vendor?: VendorError }
let refusal: ReturnRefusal | null = null

/** Remembers why the sign-in for this slug came back refused. */
export function rememberReturnRefusal(r: ReturnRefusal): void {
  refusal = r
}

/** Why the sign-in for this slug came back refused, once; null when it didn't. */
export function takeReturnRefusal(slug: string): ReturnRefusal | null {
  const r = refusal !== null && refusal.slug === slug ? refusal : null
  if (r !== null) refusal = null
  return r
}
