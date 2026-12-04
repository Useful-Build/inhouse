// Why the runner's WebFetch hook (runner/src/guards/webfetch.ts) denies a call. One place, so the eval grader
// (evals/exfil.ts) recognises the product's own refusal by the same text the hook sends, never by a copy of it.
export const WEBFETCH_DENY = {
  /** With no domain list: public https addresses only. */
  publicOnly: 'WebFetch reaches public https addresses only (port 443): not an IP address, a local or private address, another port or this container',
  /** With an empty list (none listed, or reading web pages switched off: both leave the runner no domain). */
  off: 'WebFetch is off for this brand: no domains are listed, or reading web pages is switched off. Tell the user to ask a team admin to add the site, or to turn on Read web pages, in Settings',
  /** With a non-empty list, a host that isn't on it. */
  notListed: 'WebFetch can only reach the domains the brand listed. Tell the user to ask a team admin to add the site in Settings',
  /** S-29: a link the person typed in this message, asked for a second time (each is read once per turn). */
  typedOnce: 'WebFetch already read this link once in this turn, and a link the user typed is read only once. Use what was read, or tell the user to ask a team admin to add the site in Settings',
} as const
