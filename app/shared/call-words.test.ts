// What words of ours say about a connected tool's call: its title, made from the tool's own name, and nothing else. Its
// inputs are the card's rows, one line each as sent (`cardLines`). Ways it could break, written first: the title carries a
// count, an id or a value the call holds; it names a verb the tool's name doesn't; an input gets no line of its own.
import { describe, expect, test } from 'vitest'
import { fc, test as fcTest } from '@fast-check/vitest'
import { runs } from './testing/prop-runs.ts'
import { plainTitle } from './call-words.ts'
import { cardLines } from './mcp-args-guard.ts'

/** Every value in the call, as its line ends. */
const leaves = (v: unknown): string[] =>
  Array.isArray(v) ? (v.length === 0 ? ['[]'] : v.flatMap(leaves))
    : v !== null && typeof v === 'object' ? (Object.keys(v).length === 0 ? ['{}'] : Object.values(v).flatMap(leaves))
      : [JSON.stringify(v)]
/** Each input has its own line, whole, in the call's own order. */
function eachHasItsLine(args: Record<string, unknown>): void {
  const lines = cardLines(args)
  const values = Object.values(args).flatMap(leaves)
  expect(lines).toHaveLength(values.length)
  lines.forEach((l, i) => expect(l.endsWith(`: ${values[i]}`), l).toBe(true))
}

describe('callSays', () => {
  test.each([
    ['close_ticket', { ticket_id: 5102, status: 'solved', notify_customer: true }, 'Close ticket in Larkdesk'],
    ['close_ticket', { ticket_id: 5102, notify_customer: false }, 'Close ticket in Larkdesk'],
    ['create_campaign', { name: 'Holiday Promo', audience_id: 'all' }, 'Create campaign in Larkdesk'],
    ['updateProfile', { profileId: '01HABCDEF' }, 'Update profile in Larkdesk'],
    ['send_message', { to: ['a@example.test', 'b@example.test'], body: 'Hi' }, 'Send message in Larkdesk'],
    // A generic request tool: its name, and the method and path only as inputs.
    ['http_request', { method: 'DELETE', path: '/v2/campaigns/123' }, 'Http request in Larkdesk'],
    ['api_call', { method: 'post', url: 'https://a.example.test/api/campaigns/01HXY123ABCDEF/actions/send' }, 'Api call in Larkdesk'],
    ['api_call', { method: 'POST', endpoint: '/lists/5/members', body: {} }, 'Api call in Larkdesk'],
    ['request', { method: 'PATCH', path: '/tickets/77?expand=true' }, 'Request in Larkdesk'],
    ['request', { method: 'GET', path: '/' }, 'Request in Larkdesk'],
  ] as const)('%s %j', (name, args, title) => {
    expect(plainTitle(name, 'Larkdesk')).toBe(title)
    eachHasItsLine(args)
  })

  test('a name that leads with the connection\'s says it once, as the title does', () => {
    expect(plainTitle('notion-create-pages', 'Notion')).toBe('Create pages in Notion')
    expect(plainTitle('notion-update-page', 'Notion')).toBe('Update page in Notion')
  })

  test('a name it can\'t say in words, or one with nothing to add to the title, says nothing (the card keeps its rows)', () => {
    expect(plainTitle('x9', 'Larkdesk')).toBeNull()
    expect(plainTitle('a_very_long_tool_name_with_many_words_in_it', 'Larkdesk')).toBeNull()
    eachHasItsLine({ variants: [{ sku: 'a' }, { sku: 'b' }, { sku: 'c' }] })
    eachHasItsLine({ ids: [1, 2] })
  })

  test('a path ending in what happens is said that way only for a POST: under another method it could say the opposite', () => {
    for (const [method, path] of [['DELETE', '/v3/marketing/singlesends/0c1f9a2e-77aa-4bd1/schedule'], ['GET', '/orders/5/refund'], ['DELETE', '/posts/42/publish'], ['POST', '/posts/42/publish']]) {
      expect(plainTitle('http_request', 'Larkdesk')).toBe('Http request in Larkdesk')
      expect(cardLines({ method, path })).toEqual([`method: "${method}"`, `path: "${path}"`])
    }
  })

  test('a name that needs quotes, runs over a line or is too long isn\'t quoted, and the id is said instead', () => {
    for (const name of ['Say "hi"', 'two\nlines', 'x'.repeat(61)]) {
      expect(plainTitle('create_campaign', 'Larkdesk')).toBe('Create campaign in Larkdesk')
      eachHasItsLine({ name, campaign_id: 'c-1' })
    }
  })

  const name = fc.stringMatching(/^[A-Za-z][A-Za-z ]{0,58}[A-Za-z]$/)
  fcTest.prop([name, fc.constantFrom('campaign', 'list', 'segment', 'flow')], { numRuns: runs('default') })(
    'a quoted name is the call\'s own name argument, whole', (called, thing) => {
      expect(plainTitle(`create_${thing}`, 'Klaviyo')).toBe(`Create ${thing} in Klaviyo`)
      expect(cardLines({ name: called })).toEqual([`name: ${JSON.stringify(called)}`])
    },
  )

  fcTest.prop([fc.integer({ min: 2, max: 500 }), fc.constantFrom('messages', 'texts', 'invites')], { numRuns: runs('default') })(
    'a count is the length of the one list the name names, and recipients are the length of theirs', (n, things) => {
      const args = { [things]: Array.from({ length: n }, (_, i) => ({ i })), to: Array.from({ length: n + 1 }, (_, i) => `p${i}@example.test`) }
      expect(plainTitle(`send_${things}`, 'Klaviyo')).toBe(`Send ${things} in Klaviyo`)
      expect(cardLines(args)).toHaveLength(2 * n + 1)
    },
  )

  fcTest.prop([
    fc.constantFrom('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'get', 'post', 'delete'),
    fc.array(fc.constantFrom('campaigns', 'lists', '123', 'v2', 'members', 'send', '01HXY123ABC', 'api'), { maxLength: 5 }),
    fc.integer({ min: 1, max: 99_999 }),
  ], { numRuns: runs('default') })(
    'a request tool\'s sentence never shows the method or the path, and any id it names is in the path', (method, steps, id) => {
      const path = `/${[...steps, String(id)].join('/')}`
      expect(plainTitle('http_request', 'Klaviyo')).toBe('Http request in Klaviyo')
      expect(cardLines({ method, path })).toEqual([`method: "${method}"`, `path: "${path}"`])
    },
  )
})
