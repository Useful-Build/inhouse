// The connection a sign-in is for, across the trip to the tool's login page. The login's return lands on
// `/tools/mcp?connected=1` (the callback names a connector by what comes before the colon of its account id), which holds no
// slug; this page leaves the id here, in the browser's session, just before it goes, and reads it once on the way back.
// App.tsx reads it at boot, in the entry: this file imports nothing but types, so the connect dialog's code stays out of
// Today's first load.
import type { VendorError } from '../../../../shared/vendor-error'
import type { ModeCounts } from './flow'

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

// A sign-in the connect dialog started comes back to the dialog, which opens again where the connection stands (its tools
// set, then Connected); one the tool's page started ("Sign in again") comes back to that page. The dialog leaves the
// slug here next to the pending id, and the return reads both once.
const DIALOG_KEY = 'inhouse.connect-dialog'

/** Remembers that the connect dialog started the sign-in for this slug. */
export function rememberDialogReturn(slug: string): void {
  try { sessionStorage.setItem(DIALOG_KEY, slug) } catch (e) { console.warn('Inhouse: could not remember where the sign-in returns to.', e) }
}

/** Forgets it: a sign-in started anywhere else, or one that didn't start, never comes back to the dialog by an old mark. */
export function forgetDialogReturn(): void {
  try { sessionStorage.removeItem(DIALOG_KEY) } catch (e) { console.warn('Inhouse: could not forget where the sign-in returns to.', e) }
}

/** Whether the connect dialog started the sign-in for this slug, once. */
export function takeDialogReturn(slug: string): boolean {
  try {
    const at = sessionStorage.getItem(DIALOG_KEY)
    sessionStorage.removeItem(DIALOG_KEY)
    return at === slug
  } catch (e) {
    console.warn('Inhouse: could not read where the sign-in returns to.', e)
    return false
  }
}

// A connect card in a chat (the agent's connect proposal) starts a connect too, and its sign-in comes back to that chat:
// the card's question, its chat, the connection's slug once it has one, and how it goes on (`catalog`: the card finishes it
// in one click; `address`: the connect dialog does, for an address Inhouse doesn't know and for a tool that is for the
// Admin alone). Session state only: kept
// until the connect finishes or the card's Not now, and never trusted beyond the shape below (a chat id and question id
// only pick which card answers, and the server checks that answer is this person's to give).
const CHAT_KEY = 'inhouse.connect-chat'

export type ChatConnect = { chatId: string; questionId: string; slug: string; kind: 'catalog' } | { chatId: string; questionId: string; slug: string; kind: 'address'; address: string; who?: 'me'; listed?: true }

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
  if (o.kind === 'address' && typeof o.address === 'string' && /^https:\/\/[^\s]{1,2040}$/.test(o.address)) return { chatId: o.chatId, questionId: o.questionId, slug: o.slug, kind: 'address', address: o.address, ...(o.who === 'me' ? { who: 'me' as const } : {}), ...(o.listed === true ? { listed: true as const } : {}) }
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

// What a connect started from a chat's address card connected, so the settled card can say it (the page goes straight back
// to the chat, so the person never sees the Connected step). Session state, newest last, a few cards at most.
const DONE_KEY = 'inhouse.connect-done'
const DONE_MAX = 10
export type ConnectedNote = { questionId: string; id: string; name: string; counts: ModeCounts }

const COUNT = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 100_000
function connectedNotes(): ConnectedNote[] {
  let raw: string | null
  try { raw = sessionStorage.getItem(DONE_KEY) } catch (e) { console.warn('Inhouse: could not read what a chat card connected.', e); return [] }
  if (raw === null) return []
  let v: unknown
  try { v = JSON.parse(raw) } catch { return [] }
  if (!Array.isArray(v)) return []
  return v.flatMap((o: unknown): ConnectedNote[] => {
    if (typeof o !== 'object' || o === null) return []
    const n = o as Record<string, unknown>
    const c = n.counts as Record<string, unknown> | null
    if (typeof n.questionId !== 'string' || !QUESTION_ID.test(n.questionId) || typeof n.id !== 'string' || !/^mcp:[a-z][a-z0-9]{1,23}$/.test(n.id)) return []
    if (typeof n.name !== 'string' || n.name === '' || n.name.length > 40 || typeof c !== 'object' || c === null) return []
    if (!COUNT(c.read) || !COUNT(c.write) || !COUNT(c.ask) || !COUNT(c.off)) return []
    return [{ questionId: n.questionId, id: n.id, name: n.name, counts: { read: c.read, write: c.write, ask: c.ask, off: c.off } }]
  })
}

/** Remembers what the connect for this card connected. */
export function rememberConnected(note: ConnectedNote): void {
  const kept = [...connectedNotes().filter(n => n.questionId !== note.questionId), note].slice(-DONE_MAX)
  try { sessionStorage.setItem(DONE_KEY, JSON.stringify(kept)) } catch (e) { console.warn('Inhouse: could not remember what the chat card connected.', e) }
}

/** What the connect for this card connected, or null. */
export const connectedFor = (questionId: string): ConnectedNote | null => connectedNotes().find(n => n.questionId === questionId) ?? null

// A sign-in that came back refused: the connect dialog it lands on says why, beside its "Sign in" step, instead of a toast
// that passes. Kept in memory for this one page load (App.tsx sets it at boot, the lazy connect dialog takes it).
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

// The tool page's Sign in was refused because the login server takes no Inhouse app by itself: the connect dialog it opens
// starts at the registered-app card. In memory, for this page load.
let needsAppFor: string | null = null

/** Remembers that this slug's sign-in needs a registered app. */
export function rememberNeedsApp(slug: string): void {
  needsAppFor = slug
}

/** Whether this slug's sign-in was found to need a registered app, once. */
export function takeNeedsApp(slug: string): boolean {
  const yes = needsAppFor === slug
  if (yes) needsAppFor = null
  return yes
}

// A sign-in again that the connect dialog has to start (a host to name, an app to register): the dialog opens at its
// sign-in step for this slug, even for a tool that is connected. In memory, for this page load.
let signInAgainFor: string | null = null

/** Remembers that the dialog is opened for this slug to sign in again. */
export function rememberSignInAgain(slug: string): void {
  signInAgainFor = slug
}

/** Whether the dialog was opened for this slug to sign in again, once. */
export function takeSignInAgain(slug: string): boolean {
  const yes = signInAgainFor === slug
  signInAgainFor = null
  return yes
}
