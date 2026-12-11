// The guarded redirect to a connection's own sign-in page, shared by the connect dialog and the tool page's "Sign in again".
import { agent } from '../../../agent'
import type { ConnectionDetail } from '../../../agent/types'
import { signInHost } from './flow'
import { leaveFor } from './leave'
import { forgetDialogReturn, rememberPending } from './pending'

/**
 * Where the browser goes to sign in. It goes only to the host the connection named (its own authorize address) and only over https;
 * the connection's id is left in the session just before it leaves, so the return finds its page, and never otherwise.
 * `onLeave` runs just before it leaves, never on a refusal or a failed start. 'left': on its way. 'refused': the address failed a guard, nothing was stored and nothing left. A failed start throws.
 */
export async function leaveToSignIn(c: ConnectionDetail, onLeave?: () => void): Promise<'left' | 'refused'> {
  const s = await agent.connections.startSignIn(c.id)
  const named = c.destinations !== null ? signInHost(c.destinations) : null
  let ok = false
  try { const u = new URL(s.authorizeUrl); ok = u.protocol === 'https:' && named !== null && u.host === s.host && s.host === named } catch { /* not an address */ }
  if (!ok) return 'refused'
  // A mark an earlier sign-in left must not send this one's return to the dialog: only `onLeave` sets it again.
  forgetDialogReturn()
  onLeave?.()
  rememberPending(c.id)
  leaveFor(s.authorizeUrl)
  return 'left'
}
