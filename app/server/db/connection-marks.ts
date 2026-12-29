// What a connection's address says about it, read once from the hub's answer so the address itself is never copied: its
// vendor logo, its own icon where there's no logo, and whether nobody can finish connecting it.
import { closedEntryFor } from '../../shared/catalog.ts'
import type { ConnectionState } from '../../hub/index/contract.ts'
import { knownLogoForEndpoint } from '../../shared/known-logo.ts'
import type { LogoKey } from '../../shared/known-logo.ts'

export interface ConnectionMarks {
  /** The bundled logo wins over a fetched icon, which is then dropped. */
  logo?: LogoKey
  icon?: string
  iconDue?: true
  /** It still waits for its first sign-in or key at a server the catalog has closed since. One that ever connected isn't. */
  closedUnfinished?: true
}

export function connectionMarks(c: {
  state: ConnectionState; destinations?: { mcp: string | null } | null | undefined; signedInAtMs?: number | null | undefined; lastReadAtMs?: number | null | undefined
  icon?: string | undefined; iconDue?: true | undefined
}): ConnectionMarks {
  const mcp = c.destinations?.mcp ?? null
  const neverConnected = (c.state === 'waiting_signin' || c.state === 'waiting_key') && c.signedInAtMs == null && c.lastReadAtMs == null
  const closed: ConnectionMarks = neverConnected && mcp !== null && closedEntryFor(mcp) !== null ? { closedUnfinished: true } : {}
  const logo = knownLogoForEndpoint(mcp)
  if (logo !== null) return { ...closed, logo }
  return { ...closed, ...(c.icon === undefined ? {} : { icon: c.icon }), ...(c.iconDue === undefined ? {} : { iconDue: c.iconDue }) }
}
