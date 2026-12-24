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

  test('a method and a path each get their own line, whatever the method', () => {
    for (const [method, path] of [['DELETE', '/v3/marketing/singlesends/0c1f9a2e-77aa-4bd1/schedule'], ['GET', '/orders/5/refund'], ['DELETE', '/posts/42/publish'], ['POST', '/posts/42/publish']]) {
      expect(plainTitle('http_request', 'Larkdesk')).toBe('Http request in Larkdesk')
      expect(cardLines({ method, path })).toEqual([`method: "${method}"`, `path: "${path}"`])
    }
  })

  test('a name and an id the call holds each get their own line', () => {
    for (const name of ['Say "hi"', 'two\nlines', 'x'.repeat(61)]) {
      expect(plainTitle('create_campaign', 'Larkdesk')).toBe('Create campaign in Larkdesk')
      eachHasItsLine({ name, campaign_id: 'c-1' })
    }
  })

  const key = fc.stringMatching(/^[A-Za-z_][A-Za-z0-9_ .-]{0,12}$/).filter(k => k !== '__proto__' && k !== 'constructor' && k !== 'prototype')
  const { value } = fc.letrec<{ value: unknown }>(tie => ({
    value: fc.oneof({ depthSize: 'small' }, fc.string({ maxLength: 12 }), fc.integer(), fc.boolean(), fc.constant(null), fc.array(tie('value'), { maxLength: 4 }), fc.dictionary(key, tie('value'), { maxKeys: 4 })),
  }))
  fcTest.prop([fc.dictionary(key, value, { maxKeys: 6 })], { numRuns: runs('default') })('whatever a call carries, each value has its own line, whole, in the call\'s order', args => {
    // With no inputs at all the card says so in one line of its own.
    fc.pre(Object.keys(args).length > 0)
    eachHasItsLine(args)
  })
})
