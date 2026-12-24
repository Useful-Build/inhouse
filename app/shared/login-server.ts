// Whose login server a sign-in's addresses are. A tool's own metadata names three: the page a person signs in at
// (`authorize`), where Inhouse picks up the sign-in (`token`), and the server that vouches for both (`issuer`). A person
// only sees the first, so a known vendor's page is taken only with that vendor's own other two, and any other sign-in
// that finishes on another host names that host before anyone leaves. Read by the hub (connections/detect.ts,
// oauth/flow.ts) and the connect dialog.
import { CATALOG } from './catalog.ts'

/** A sign-in's three addresses, as a connection's destinations hold them. */
type LoginAddresses = { issuer: string | null; authorize: string | null; token: string | null }
type LoginHosts = { issuer: string; authorize: string; token: string }

/** An address's host name: lower case, without a port or the root dot (`vendor.com.` is vendor.com). */
const nameOf = (address: string): string => new URL(address).hostname.replace(/\.$/, '')

/** The login servers we know: the catalog's, and those of the big accounts tools sign in with (their own metadata, read 2026-12-24). */
const KNOWN: readonly LoginHosts[] = [
  ...CATALOG.map(({ signIn: s }) => ({ issuer: nameOf(s.issuer), authorize: nameOf(s.authorize), token: nameOf(s.token) })),
  { issuer: 'accounts.google.com', authorize: 'accounts.google.com', token: 'oauth2.googleapis.com' },
  { issuer: 'login.microsoftonline.com', authorize: 'login.microsoftonline.com', token: 'login.microsoftonline.com' },
  { issuer: 'mcp.slack.com', authorize: 'slack.com', token: 'slack.com' },
  { issuer: 'slack.com', authorize: 'slack.com', token: 'slack.com' },
  { issuer: 'github.com', authorize: 'github.com', token: 'github.com' },
]

/** Whether the sign-in page is a known vendor's while its token address or issuer isn't that vendor's. */
export function mixedLoginServer(d: { issuer: string; authorize: string; token: string }): boolean {
  const known = KNOWN.filter(k => k.authorize === nameOf(d.authorize))
  return known.length > 0 && !known.some(k => k.token === nameOf(d.token) && k.issuer === nameOf(d.issuer))
}

const within = (a: string, b: string): boolean => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`)
const parent = (host: string): string => host.split('.').slice(-2).join('.')

/**
 * The hosts besides the sign-in page's own that take part in a sign-in, for the person to confirm: the token address's
 * (it receives the sign-in) unless one host is within the other, and the issuer's when it is on another site. Two hosts
 * that only share a parent may belong to different owners (a shared hosting domain), so the token's is named then too.
 * None for a known login server.
 */
export function otherLoginHosts(d: LoginAddresses): string[] {
  if (d.authorize === null || d.token === null || d.issuer === null) return []
  const page = nameOf(d.authorize)
  if (KNOWN.some(k => k.authorize === page)) return []
  const token = nameOf(d.token)
  const issuer = nameOf(d.issuer)
  return [...new Set([...(within(token, page) ? [] : [token]), ...(parent(issuer) === parent(page) ? [] : [issuer])])]
}
