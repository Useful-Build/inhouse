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

/** Second-level labels under a two-letter country code that make a name like example.co.uk a bare site. */
const COUNTRY_SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'ne', 'or', 'go'])

/** A bare site: two labels, or three under a country code like example.co.uk; never one that starts with `www`. */
const bareSite = (host: string): boolean => {
  const labels = host.split('.')
  return labels[0] !== 'www' && (labels.length === 2 || (labels.length === 3 && COUNTRY_SECOND_LEVEL.has(labels[1]!) && /^[a-z]{2}$/.test(labels[2]!)))
}

/**
 * The other half of a site's www pair (S-27), or null when it has none: a bare site (`bareSite`) pairs with its `www.`
 * name, and `www.` plus a bare site with that bare site; the same rule both ways, so `www.docs.example.com` lists only
 * itself, like docs.example.com. A pair the list rule would refuse has none. Never a wildcard: both are exact hosts,
 * each its own row an admin can remove.
 */
export function wwwPair(host: string): string | null {
  let pair: string | null = null
  if (host.startsWith('www.') && bareSite(host.slice(4))) pair = host.slice(4)
  else if (bareSite(host)) pair = `www.${host}`
  return pair !== null && HOSTNAME_PATTERN.test(pair) && parseHostlist(pair) !== null ? pair : null
}

/**
 * The list with a site added (S-27): the host, then its www pair as a second row when it has one that isn't listed yet.
 * The pair is left out when it doesn't fit (50 websites, 4,000 characters); the host alone then follows `withHost`'s rules.
 * `added` names what goes in, in order.
 */
export function withSite(saved: string, host: string): { value: string; added: string[] } | { error: string } {
  const one = withHost(saved, host)
  if ('error' in one) return one
  const pair = wwwPair(host)
  if (pair === null || hostsOf(saved).includes(pair)) return { value: one.value, added: [host] }
  const both = withHost(one.value, pair)
  return 'error' in both ? { value: one.value, added: [host] } : { value: both.value, added: [host, pair] }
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
