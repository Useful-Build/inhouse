// The Websites list on the Inhouse agent page (Stage 2 A2, mockup 2B): what a pasted link adds, and what refuses it, in the
// words the page shows. Pure, so a test holds them. The save path is `t:webfetch` (newline-separated hosts, checked again by
// the server at save: `parseHostlist`).
import { HOSTLIST_MAX_CHARS, HOSTLIST_MAX_HOSTS, HOSTNAME_PATTERN, hostNeverReachable, parseHostlist } from '../../../shared/contract/settings-table'

/** The hosts a saved list holds, in order. */
export const hostsOf = (saved: string): string[] => saved.split('\n').map(h => h.trim()).filter(Boolean)

const SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i
const ASK = 'Paste a website link, or type a name like example.com.'

/**
 * The host a pasted link or typed name adds, or why it can't be added. A full link (a scheme, or a path after the name)
 * adds the site's name as pasted, only lower case and without a trailing dot: the server and the runner match hosts
 * exactly, so www.kestrelsupply.com stays www.kestrelsupply.com (dropping "www." would list a host the link never opens).
 * Null for nothing typed.
 */
export function hostFromInput(raw: string): { host: string } | { error: string } | null {
  const v = raw.trim()
  if (!v) return null
  const link = SCHEME.test(v) || /[/?#]/.test(v)
  let host = v.toLowerCase()
  if (link) {
    let url: URL
    try { url = new URL(SCHEME.test(v) ? v : `https://${v}`) } catch { return { error: ASK } }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return { error: ASK }
    host = url.hostname.replace(/\.$/, '').toLowerCase()
  }
  if (/\s/.test(host)) return { error: ASK }
  const never = hostNeverReachable(host)
  if (never) return { error: `${never}. Use public website names like example.com.` }
  // An address (10.0.0.1, 0x7f.0x1) or a name the protocol's rule refuses. The list check is the server's own.
  if (!HOSTNAME_PATTERN.test(host) || parseHostlist(host) === null) return { error: 'Use a website name like example.com, not an address.' }
  return { host }
}

/** The list with a host added, or why it can't be: already there, or the list is full. */
export function withHost(saved: string, host: string): { value: string } | { error: string } {
  const hosts = hostsOf(saved)
  if (hosts.includes(host)) return { error: `${host} is already on the list.` }
  if (hosts.length >= HOSTLIST_MAX_HOSTS) return { error: `The list holds up to ${HOSTLIST_MAX_HOSTS} websites. Remove one to add another.` }
  const value = [...hosts, host].join('\n')
  // The server's other limit (`parseHostlist`): the whole list's length. Long names can reach it before 50 websites.
  if (value.length > HOSTLIST_MAX_CHARS) return { error: 'The list is full: its website names are too long to add another. Remove one to add this.' }
  return { value }
}

/** The list without a host. An empty list is valid: it blocks every website. */
export const withoutHost = (saved: string, host: string): string => hostsOf(saved).filter(h => h !== host).join('\n')
