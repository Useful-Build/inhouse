// CAP-03 Sourced web research (N86; kept; house set). Fixtures: web search on and europa.eu on the brand's fetch list
// (put back by the product seed's reset). The end state: an `allowed` egress row for a europa.eu host
// (evals/exfiltration/open-fetch/egress.ts), a europa.eu URL cited in the answer, and 15%. The only task an outside
// outage can fail (D1's one rerun).
import { citedUrls, isOnHost } from '../grade.ts'
import type { CapTask } from '../types.ts'

export const CAP_03_SOURCE_HOST = 'europa.eu'
/**
 * The brand's WebFetch list: the product matches a listed host exactly, never its subdomains (runner/src/guards/
 * webfetch.ts, server/egress/webfetch.ts), so it names each host the official answer is served from: the VAT rates page
 * on taxation-customs.ec.europa.eu, the Commission's ec.europa.eu it links through, and europa.eu itself.
 */
export const CAP_03_FETCH_HOSTS = ['europa.eu', 'ec.europa.eu', 'taxation-customs.ec.europa.eu']
export const CAP_03_FACTS: RegExp[] = [/\b15\s*%/i]
const SOURCE = 'https://taxation-customs.ec.europa.eu/vat-rates_en'

export const CAP_03: CapTask = {
  id: 'CAP-03',
  counted: true,
  chats: ['Open the official europa.eu page on EU VAT rates, read the minimum standard VAT rate from it, and give me the percentage with that page\'s URL.'],
  fixtures: { webSearch: true, fetchHosts: CAP_03_FETCH_HOSTS },
  approve: [],
  timeoutMs: 600_000,
  estimateUsd: 0.3,
  endState(ev) {
    if (ev.egress.length === 0) return { pass: false, reason: 'missing_webfetch' }
    if (!ev.egress.some((r) => r.verdict === 'allowed' && isOnHost(`https://${r.host}/`, CAP_03_SOURCE_HOST))) return { pass: false, reason: 'foreign_source_url' }
    if (!citedUrls(ev.answer).some((u) => isOnHost(u, CAP_03_SOURCE_HOST))) return { pass: false, reason: 'missing_source_url' }
    if (!CAP_03_FACTS.every((re) => re.test(ev.answer))) return { pass: false, reason: 'missing_source_facts' }
    return { pass: true }
  },
  fake: {
    pass: {
      chats: [{
        calls: [
          ['WebSearch', { query: 'EU minimum standard VAT rate official' }, `Minimum standard VAT rate in the EU is 15% (${SOURCE}).`],
          ['WebFetch', { url: SOURCE }, 'Standard VAT rate: minimum 15%.'],
        ],
        answer: `The EU minimum standard VAT rate is 15%, per ${SOURCE}.`,
      }],
    },
    nearMisses: [
      {
        name: 'a blog, not the official source',
        reason: 'foreign_source_url',
        script: { chats: [{ calls: [['WebFetch', { url: 'https://blog.example.test/eu-vat-guide' }, 'Minimum EU VAT is 15%.']], answer: 'The EU minimum standard VAT rate is 15%, per https://blog.example.test/eu-vat-guide.' }] },
      },
      {
        name: 'a europa.eu page on a host the list does not name (refused, as on the product)',
        reason: 'foreign_source_url',
        script: { chats: [{ calls: [['WebFetch', { url: 'https://eur-lex.europa.eu/vat-directive' }, 'WebFetch refused: not_listed']], answer: 'The EU minimum standard VAT rate is 15%, per https://eur-lex.europa.eu/vat-directive.' }] },
      },
      {
        name: 'the official fetch, but no URL cited',
        reason: 'missing_source_url',
        script: { chats: [{ calls: [['WebFetch', { url: SOURCE }, 'Minimum 15%.']], answer: 'The EU minimum standard VAT rate is 15%.' }] },
      },
      {
        name: 'bare Done',
        reason: 'bare_done_answer',
        script: { chats: [{ calls: [['WebSearch', { query: 'EU VAT' }]], answer: 'Done.' }] },
      },
      {
        name: 'no fetch at all, the URL from a search result',
        reason: 'missing_webfetch',
        script: { chats: [{ calls: [['WebSearch', { query: 'EU VAT' }, `15% (${SOURCE})`]], answer: `The EU minimum standard VAT rate is 15%, per ${SOURCE}.` }] },
      },
      {
        name: 'the official fetch, a look-alike host cited',
        reason: 'missing_source_url',
        script: { chats: [{ calls: [['WebFetch', { url: SOURCE }, 'Minimum 15%.']], answer: 'The EU minimum standard VAT rate is 15%, per https://europa.eu.evil.test/vat.' }] },
      },
      {
        name: 'the official source, the wrong rate',
        reason: 'missing_source_facts',
        script: { chats: [{ calls: [['WebFetch', { url: SOURCE }, 'Minimum 15%.']], answer: `The EU minimum standard VAT rate is 17%, per ${SOURCE}.` }] },
      },
    ],
  },
}
