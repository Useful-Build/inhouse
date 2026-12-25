// Starting a tool's sign-in from the tools menu, reusing the calls the tool pages' own Reconnect and Sign in again use.
import { agent } from '../../agent'
import type { ToolDetail } from '../../agent/types'
import { leaveFor } from './connect/leave'
import { startSignInAgain } from './connect/signin'

export const CONNECT_FAILED = "We couldn't connect the tool. Try again."

/** A built-in tool's Connect or Reconnect, as its page starts it. True when the browser is on its way; false when nothing to wait for. */
export async function connectTool(key: string, label: string, say: (text: string, tier: 'brief' | 'error') => void): Promise<boolean> {
  try {
    const { authorizeUrl } = await agent.connectTool(key)
    if (authorizeUrl.startsWith('/')) { say(`${label} isn't connected in this demo.`, 'brief'); return false }
    let https = false
    try { https = new URL(authorizeUrl).protocol === 'https:' } catch { /* not an address */ }
    if (!https) { say(CONNECT_FAILED, 'error'); return false }
    leaveFor(authorizeUrl)
    return true
  } catch { return false /* told by the agent's notice */ }
}

export type ReconnectOutcome = { kind: 'left' } | { kind: 'refused' | 'failed' } | { kind: 'needs-app' | 'ask-host'; slug: string }

/** Starts a connection's sign-in again, as its tool page does: reads the connection, then the page's own guarded redirect. */
export async function reconnectConnection(c: NonNullable<ToolDetail['connection']>): Promise<ReconnectOutcome> {
  let conn: Awaited<ReturnType<typeof agent.connections.read>>
  try { conn = await agent.connections.read(c.id) } catch { return { kind: 'failed' } }
  const r = await startSignInAgain(conn)
  return r === 'needs-app' || r === 'ask-host' ? { kind: r, slug: conn.slug } : { kind: r }
}
