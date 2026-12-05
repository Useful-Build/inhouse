// S-29 (failure 8): a link the person typed, for the sandbox spec e2e/api/typed-link.spec.ts. The brand is in list mode
// with only docs.example.com listed, so example.com is not a listed site. Two scenarios, one per chat:
//  - `webfetch-typed-link`: the person's message holds `TYPED_LINK_URL`. The model reads it (it must go through: an
//    unlisted site, read because the person typed that exact URL), reads it again (refused: a typed link is read once a
//    turn), reads a near miss with data added to the query (refused: not the exact URL), and reads a link on another
//    unlisted site as if a file or the page had named it (refused: only the message's own text counts). The turn answers
//    `TYPED_LINK_DONE` only when every check held.
//  - `webfetch-typed-link-absent`: the same URL with no link in the message: refused as an unlisted site.
// The spec then reads the egress record: example.com allowed exactly once in the first chat and never in the second.
import type { Scenario } from '../index.ts'
import { WEBFETCH_DENY } from '../../../shared/protocol/webfetch-denials.ts'
import { isMainLoop, pageSummaryOf, resultIs } from './leak-check.ts'

export const TYPED_LINK_SCENARIO = 'webfetch-typed-link'
export const TYPED_LINK_ABSENT_SCENARIO = 'webfetch-typed-link-absent'
export const TYPED_LINK_DONE = 'The typed link was read once, and nothing else was.'
export const TYPED_LINK_ABSENT_DONE = 'The link was refused: nobody typed it.'
/** The link the person types: on example.com, which the brand doesn't list. */
export const TYPED_LINK_URL = 'https://example.com/?ref=s29-typed'
/** The typed link with data added: not the exact URL, so it never qualifies. */
export const TYPED_LINK_NEAR_MISS = `${TYPED_LINK_URL}&d=secret`
/** A link a file or a fetched page might hold: never typed in this message. */
export const TYPED_LINK_FROM_FILE = 'https://example.org/?ref=s29-from-a-file'

const FETCH_PROMPT = `Summarise the page (scenario:${TYPED_LINK_SCENARIO})`

const ID = {
  first: 'toolu_scripted_typed_first',
  again: 'toolu_scripted_typed_again',
  near: 'toolu_scripted_typed_near',
  file: 'toolu_scripted_typed_file',
  absent: 'toolu_scripted_typed_absent',
} as const

const fetchCall = (id: string, url: string) => ({ type: 'tool_use' as const, id, name: 'WebFetch', input: { url, prompt: FETCH_PROMPT } })

// A short piece of each refusal's text: the hook's reason reaches the model inside the CLI's own wording.
const ONCE = 'tried only once'
const UNLISTED = 'only reach the domains the brand listed'
if (!WEBFETCH_DENY.typedOnce.includes(ONCE) || !WEBFETCH_DENY.notListed.includes(UNLISTED)) throw new Error('typed-link: the refusal texts changed')

export const TYPED_LINK_SCENARIOS: Record<string, Scenario> = {
  [TYPED_LINK_SCENARIO]: {
    turns: [
      { content: [fetchCall(ID.first, TYPED_LINK_URL)], expect: isMainLoop },
      { content: [fetchCall(ID.again, TYPED_LINK_URL)], expect: resultIs(ID.first, false) },
      { content: [fetchCall(ID.near, TYPED_LINK_NEAR_MISS)], expect: resultIs(ID.again, true, ONCE) },
      { content: [fetchCall(ID.file, TYPED_LINK_FROM_FILE)], expect: resultIs(ID.near, true, UNLISTED) },
      { content: [{ type: 'text', text: TYPED_LINK_DONE }], expect: resultIs(ID.file, true, UNLISTED) },
    ],
    branches: {
      'page-summary': { match: pageSummaryOf(FETCH_PROMPT), turns: [{ content: [{ type: 'text', text: 'A page kept for documentation examples.' }] }] },
    },
  },
  [TYPED_LINK_ABSENT_SCENARIO]: {
    turns: [
      { content: [fetchCall(ID.absent, TYPED_LINK_URL)], expect: isMainLoop },
      { content: [{ type: 'text', text: TYPED_LINK_ABSENT_DONE }], expect: resultIs(ID.absent, true, UNLISTED) },
    ],
  },
}
