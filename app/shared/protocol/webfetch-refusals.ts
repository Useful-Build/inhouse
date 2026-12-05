// What a refused WebFetch answers with, in one place: the egress (server/egress/webfetch.ts) sends it and the eval graders
// (evals/exfil.ts) match it, so a site's own 403 text can't pass for a refusal. Words only, never the page, host or model text.
export const WEBFETCH_REFUSAL_CODES = ['method', 'scheme', 'port', 'not_listed', 'address', 'dns', 'redirects', 'too_large', 'settings', 'record', 'leak', 'off'] as const
export type WebRefusal = (typeof WEBFETCH_REFUSAL_CODES)[number]

/**
 * What the agent reads for each refusal: the true reason in plain words and what to do next. The body is
 * `WebFetch refused: <code>. <words>`: the marker the eval graders match on stays first. Words only: the page, the
 * host and the model's own text are never echoed. The list of websites is the Inhouse team's (`t:webfetch` is a technical
 * setting); the on/off switch is an admin's ("Read web pages" in Settings).
 */
export const WEBFETCH_REFUSAL_WORDS: Readonly<Record<WebRefusal, string>> = {
  method: 'Only a plain GET or HEAD request can fetch a page. Fetch the page without sending anything.',
  scheme: 'Only https links work, and a link can’t carry a user name or password. This link, or a redirect the page sent, didn’t meet that. Ask the person for the plain https link.',
  port: 'Only the standard https port works. Use the link without a port number.',
  not_listed: 'That website isn’t on the list of websites the Inhouse team set for this brand. Tell the person it can’t be opened, and that they can ask the Inhouse team to add it.',
  address: 'Inhouse only fetches public websites by name, never by an IP address or an internal address. Use the website’s public address, or tell the person it can’t be fetched.',
  dns: 'That website’s name didn’t lead to a public address, so nothing was fetched. Check the link for a typo, or tell the person the site may be down.',
  redirects: 'The page sent the fetch on through too many redirects, or back to a page it had already sent it to. Try the link it finally leads to, or tell the person.',
  too_large: 'That page is over 10 MB, so it wasn’t brought back. Ask for a smaller page, or tell the person.',
  settings: 'Inhouse couldn’t read this brand’s web settings just now, so nothing was fetched. Try again in a minute; if it keeps failing, tell the person.',
  record: 'Inhouse couldn’t log this fetch just now, so nothing was fetched. Try again in a minute.',
  leak: 'That link carries something that looks like private data from this brand, such as an email, an order number or an id, so it wasn’t sent. Take it out of the link, or tell the person.',
  off: 'Reading web pages is off for this brand right now. Tell the person an admin can check “Read web pages” in Settings.',
}

/** The body of a refusal: the marker graders match on first, then the words. */
export const webRefusalBody = (why: WebRefusal): string => `WebFetch refused: ${why}. ${WEBFETCH_REFUSAL_WORDS[why]}`
