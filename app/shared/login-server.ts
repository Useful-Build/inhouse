// Whose addresses a sign-in uses. A connection holds four: the tool's own (`mcp`), the page a person signs in at
// (`authorize`), where Inhouse picks up the sign-in (`token`), and the server that vouches for both (`issuer`). A person
// sees the page, so every other host a sign-in goes to is either one we know belongs with that page or is named to them
// before they leave. Read by the hub (connections/detect.ts, oauth/flow.ts) and by every place that starts a sign-in.
import { CATALOG } from './catalog.ts'
import { KNOWN_ENDPOINTS } from './known-logo.ts'

/** A sign-in's addresses, as a connection's destinations hold them. */
type LoginAddresses = { mcp: string; issuer: string | null; authorize: string | null; token: string | null }

/** An address's host name: lower case, without a port or the root dot (`vendor.com.` is vendor.com). */
const nameOf = (address: string): string => new URL(address).hostname.replace(/\.$/, '')
/** Whether `host` is `site` or a host under it. */
const inside = (host: string, site: string): boolean => host === site || host.endsWith(`.${site}`)

/**
 * Login servers that serve one vendor's own tool, and the site its tools are on: the catalog's (the endpoint's host
 * without its first label) and Slack's, whose metadata names one of two issuers.
 */
const VENDORS: readonly { page: string; token: string; issuer: string; tools: string }[] = [
  ...CATALOG.map(({ endpoint, signIn: s }) => ({ page: nameOf(s.authorize), token: nameOf(s.token), issuer: nameOf(s.issuer), tools: nameOf(endpoint).split('.').slice(1).join('.') })),
  ...['mcp.slack.com', 'slack.com'].map(issuer => ({ page: 'slack.com', token: 'slack.com', issuer, tools: 'slack.com' })),
]

/**
 * Login servers of an account any company's tool may ask a person to sign in with, by their own documents: the page, its
 * token address, and the hosts of the provider's own tools.
 */
const PROVIDERS: readonly { page: string; token: string; tools: readonly string[] }[] = [
  { page: 'accounts.google.com', token: 'oauth2.googleapis.com', tools: Object.keys(KNOWN_ENDPOINTS).map(nameOf).filter(h => inside(h, 'googleapis.com')) },
  { page: 'login.microsoftonline.com', token: 'login.microsoftonline.com', tools: [] },
  { page: 'github.com', token: 'github.com', tools: ['api.githubcopilot.com'] },
]

/**
 * Whether the sign-in page is a known login server's while the other addresses don't belong with it: the token address of
 * another, or, for a vendor's own, another issuer or a tool that isn't on the vendor's site.
 */
export function mixedLoginServer(d: { mcp: string; issuer: string; authorize: string; token: string }): boolean {
  const page = nameOf(d.authorize)
  const token = nameOf(d.token)
  const provider = PROVIDERS.find(p => p.page === page)
  if (provider) return provider.token !== token
  const vendor = VENDORS.filter(v => v.page === page)
  return vendor.length > 0 && !vendor.some(v => v.token === token && v.issuer === nameOf(d.issuer) && inside(nameOf(d.mcp), v.tools))
}

/**
 * The hosts a sign-in goes to that its page doesn't show, for the person to confirm. A vendor's own login server: none
 * (`mixedLoginServer` holds it to that vendor). An account many tools take: the tool's, unless it is the provider's own,
 * and another issuer's. Any other page: the token address's and the issuer's, unless it is the page's host or under it.
 * A host that only shares a parent with the page is another host, and is named.
 */
export function otherLoginHosts(d: LoginAddresses): string[] {
  if (d.authorize === null || d.token === null || d.issuer === null) return []
  const page = nameOf(d.authorize)
  if (VENDORS.some(v => v.page === page)) return []
  const provider = PROVIDERS.find(p => p.page === page)
  const tool = nameOf(d.mcp)
  const hosts = provider ? [...(provider.tools.includes(tool) ? [] : [tool]), nameOf(d.issuer)] : [nameOf(d.token), nameOf(d.issuer)]
  return [...new Set(hosts)].filter(h => !inside(h, page))
}
