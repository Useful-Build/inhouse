// The web line (prompt v9, S-06): what the agent can reach on the web this turn, so it doesn't try a site it can't read
// and can say why a search isn't there. Built from the turn's own stored reach (route 29 resolved it from the brand's
// settings: `t:webfetch`, `t:webfetch_on`, `t:webfetch_mode`, `t:websearch`), the same values the runner and the egress
// get. Web fetch switched off and switched on with no site listed both send the runner no host; `fetchOn` (the turn's
// stored `t:webfetch_on`) tells them apart, so the line gives the right reason. Host names are an admin's, each checked against HOSTNAME_PATTERN when saved and again here: one that fails is left
// out. In the system prompt, not the turn's lines: it changes only when an admin changes a setting.
// Orchestrator text: a change is a new prompt version with eval results.
import { HOSTNAME_PATTERN } from '../../shared/contract/settings-table.ts'

/**
 * A turn's web reach: its WebFetch list (null: any public host, open mode; []: none), whether an admin has web fetch on
 * (false: the list is [] because it is off; a turn stored before v9 reads as on), and whether web search is on.
 */
export interface TurnWeb { fetch: readonly string[] | null; fetchOn: boolean; search: boolean }

const join = (names: readonly string[]): string =>
  (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`)

export function webLine(w: TurnWeb): string {
  const hosts = w.fetch === null ? null : [...new Set(w.fetch.filter(h => HOSTNAME_PATTERN.test(h)))]
  const fetch = !w.fetchOn
    ? "Web pages: web fetch is off for this brand, so you can't open any page. If the person needs one, say an admin can turn it on in Settings."
    : hosts === null
    ? 'Web pages: web fetch can open any public page.'
    : hosts.length === 0
      ? "Web pages: no site is listed for reading, so web fetch can't open any page. If the person needs one, say an admin can add the site in Settings."
      : `Web pages: web fetch can open pages only on the sites the brand listed: ${join(hosts)}. Don't try any other site; if the person needs one, say an admin can add it in Settings.`
  const search = w.search
    ? 'Web search is on.'
    : "Web search is off for this brand, so you have no search tool. If the person needs a search, say an admin can turn it on in Settings."
  return `${fetch} ${search}`
}
