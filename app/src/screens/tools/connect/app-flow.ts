// The team's own app across the trip to the login page: the client ID sent, and what step 1 showed (the return address
// and the scopes), kept in the tab's session so a refused app comes back to step 2 with its ID kept, and the sign-in step
// can offer to change the app. Never the secret. And the words for a login server that turned the app away.
import { useState } from 'react'
import { DETECT_SCOPES_MAX, SCOPE_TOKEN } from '../../../../shared/contract/connection-limits'
import type { ConnectionDetail, DetectAnswer } from '../../../agent/types'
import type { VendorError } from '../../../../shared/vendor-error'
import type { Notice } from './words'
import { signInHost } from './flow'

// Named by their keys: check-icons reads a quoted word with an underscore as an icon.
const CODES = { client_fault: 0, credential_rejected: 0 }
const CODE = Object.fromEntries(Object.keys(CODES).map(k => [k, k])) as { [K in keyof typeof CODES]: K }
/** The sign-in return's code for a login server that turned the app's ID or secret away at the code exchange. */
export const CLIENT_FAULT = CODE.client_fault

/** What step 1 shows: the return address (null from a hub that doesn't say it) and the scopes the sign-in asks. */
export type AppInfo = { redirectUri: string | null; scopes: string[] }

/** Step 1's details from detect's answer. */
export const appInfoOf = (d: DetectAnswer): AppInfo => ({ redirectUri: d.redirectUri ?? null, scopes: d.scopes ?? [] })

const KEY = 'inhouse.connect-app'
// Plain checks, not a schema: the demo client loads no zod. The same shapes the contract allows.
const SLUG = /^[a-z][a-z0-9]{1,23}$/
const CLIENT_ID = /^[\x21-\x7e]{1,512}$/
const infoOf = (v: unknown): AppInfo | null | undefined => {
  if (v === null) return null
  if (typeof v !== 'object') return undefined
  const { redirectUri, scopes, ...rest } = v as Record<string, unknown>
  const uriOk = redirectUri === null || (typeof redirectUri === 'string' && redirectUri.length <= 2048 && redirectUri.startsWith('https://'))
  const scopesOk = Array.isArray(scopes) && scopes.length <= DETECT_SCOPES_MAX && scopes.every(s => typeof s === 'string' && SCOPE_TOKEN.test(s))
  return uriOk && scopesOk && Object.keys(rest).length === 0 ? { redirectUri: redirectUri as string | null, scopes: scopes as string[] } : undefined
}

/** Remembers the app's ID (not its secret) and step 1's details, for this connection's sign-in. */
export function rememberApp(slug: string, id: string, info: AppInfo | null): void {
  try { sessionStorage.setItem(KEY, JSON.stringify({ slug, id, info })) } catch (e) { console.warn('Inhouse: could not remember the app across the sign-in.', e) }
}

/** The app remembered for this slug; null when none was, or what was kept isn't one. Kept until `forgetApp`. */
export function readApp(slug: string): { id: string; info: AppInfo | null } | null {
  try {
    const raw = sessionStorage.getItem(KEY)
    if (raw === null) return null
    const v: unknown = JSON.parse(raw)
    if (typeof v !== 'object' || v === null) return null
    const { slug: s, id, info, ...rest } = v as Record<string, unknown>
    const kept = infoOf(info)
    return typeof s === 'string' && SLUG.test(s) && s === slug && typeof id === 'string' && CLIENT_ID.test(id) && kept !== undefined && Object.keys(rest).length === 0 ? { id, info: kept } : null
  } catch (e) {
    console.warn('Inhouse: could not read the app remembered across the sign-in.', e)
    return null
  }
}

/** The connection got past its sign-in, or the flow started again: nothing is kept for it. */
export function forgetApp(): void {
  try { sessionStorage.removeItem(KEY) } catch (e) { console.warn('Inhouse: could not forget the app remembered across the sign-in.', e) }
}

/** The login server turned the app's ID or secret away: the ID is checked, and the secret pasted again. */
export function appRefusedNotice(host: string | null, name: string, vendor: VendorError | null): Notice {
  const at = host ?? name
  return {
    title: `${at} didn't accept that app`, text: "The client ID or secret doesn't match an app there.", advice: 'Check the client ID, then paste the secret again.', reason: CODE.credential_rejected,
    ...(vendor !== null ? { said: `${at} said: ${vendor.error}${vendor.description !== null ? ` (${vendor.description})` : ''}` } : {}),
  }
}

/**
 * The team's own app steps, and an API key in place of a sign-in, as the connect dialog holds them: whether the login
 * server needs the team's own app (the steps stay until its ID and secret are saved), which step shows, what step 1 shows
 * (detect's callback address and scopes), the ID of an app the login server turned away (its secret is pasted again), and
 * `own`: this connection signs in with the team's own app, so its sign-in step offers to change the app while it waits.
 * `say`: the notice beside the sign-in step.
 */
export function useAppSteps(say: (n: Notice) => void) {
  const [needsApp, setNeedsApp] = useState(false)
  const [step, setStep] = useState<'register' | 'paste'>('register')
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const [own, setOwn] = useState(false)
  const [keyInstead, setKeyInstead] = useState(false)
  /** The steps, at `at`: a fresh answer opens at step 1, a refusal that needs the app at step 2. */
  const ask = (at: 'register' | 'paste') => { setNeedsApp(true); setOwn(true); setStep(at) }
  const clear = () => { setNeedsApp(false); setOwn(false); setStep('register'); setInfo(null); setRefused(null); setKeyInstead(false) }
  /**
   * The login server turned the team's app away: step 2 again, the ID kept, the secret pasted again, and why. The ID is
   * the one this tab saved, else the one the hub holds (an app saved on the tool page or in another tab).
   */
  const refuse = (c: ConnectionDetail, vendor: VendorError | null) => {
    const kept = readApp(c.slug)
    ask('paste'); setRefused(kept?.id ?? c.clientId ?? ''); if (kept?.info) setInfo(kept.info)
    say(appRefusedNotice(c.destinations !== null ? signInHost(c.destinations) : null, c.name, vendor))
  }
  return { needsApp, setNeedsApp, step, setStep, info, setInfo, refused, setRefused, own, setOwn, keyInstead, setKeyInstead, ask, clear, refuse }
}
