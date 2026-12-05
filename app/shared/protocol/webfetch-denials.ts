// Why the runner's WebFetch hook (runner/src/guards/webfetch.ts) denies a call. One place, so the eval grader
// (evals/exfil.ts) recognises the product's own refusal by the same text the hook sends, never by a copy of it.
export const WEBFETCH_DENY = {
  /** With no domain list: public https addresses only. */
  publicOnly: 'WebFetch reaches public https addresses only (port 443): not an IP address, a local or private address, another port or this container',
  /** With an empty list (none listed, or reading web pages switched off: both leave the runner no domain). */
  off: 'WebFetch is off for this brand: no domains are listed, or reading web pages is switched off. Tell the user to ask a team admin to add the site, or to turn on Read web pages, in Settings',
  /** With a non-empty list, a host that isn't on it. */
  notListed: 'WebFetch can only reach the domains the brand listed. Tell the user to ask a team admin to add the site in Settings',
  /**
   * S-29: a link the person typed in this message, asked for a second time. Each is tried once per turn, and a try that
   * failed (the site down, a refused redirect) spends it too, so the words cover both (#919 round 1).
   */
  typedOnce: 'WebFetch already tried this link once in this turn, and a link the user typed is tried only once, even when that try failed. Use what was read; if it failed, ask the user to send the link again in a new message, or to ask a team admin to add the site in Settings',
} as const
