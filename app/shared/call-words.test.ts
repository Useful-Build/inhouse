// A connected tool's call said in plain sentences. Ways it could break, written first: the sentence names a thing, an id
// or a count the call doesn't carry (it would promise what the call won't do); it leads with technical detail (the
// method, the path, a raw argument name); a generic request tool reads as "Request in X"; a name it can't say leaves an
// empty or cut sentence.
import { describe, expect, test } from 'vitest'
import { fc, test as fcTest } from '@fast-check/vitest'
import { runs } from './testing/prop-runs.ts'
import { callSays } from './call-words.ts'

describe('callSays', () => {
  test.each([
    ['close_ticket', { ticket_id: 5102, status: 'solved', notify_customer: true }, 'Close ticket 5102 in Larkdesk. It notifies the customer.'],
    ['close_ticket', { ticket_id: 5102, notify_customer: false }, "Close ticket 5102 in Larkdesk. It doesn't notify the customer."],
    ['create_campaign', { name: 'Holiday Promo', audience_id: 'all' }, 'Create a campaign called “Holiday Promo” in Larkdesk.'],
    ['updateProfile', { profileId: '01HABCDEF' }, 'Update profile 01HABCDEF in Larkdesk.'],
    ['send_message', { to: ['a@example.test', 'b@example.test'], body: 'Hi' }, 'Send a message to 2 recipients in Larkdesk.'],
    // A generic request tool: the method as what it does, the path's thing (and its id), never the method or path.
    ['http_request', { method: 'DELETE', path: '/v2/campaigns/123' }, 'Delete campaign 123 in Larkdesk.'],
    ['api_call', { method: 'post', url: 'https://a.example.test/api/campaigns/01HXY123ABCDEF/actions/send' }, 'Send campaign 01HXY123ABCDEF in Larkdesk.'],
    ['api_call', { method: 'POST', endpoint: '/lists/5/members', body: {} }, 'Add to members of list 5 in Larkdesk.'],
    ['request', { method: 'PATCH', path: '/tickets/77?expand=true' }, 'Change ticket 77 in Larkdesk.'],
    ['request', { method: 'GET', path: '/' }, 'Read data in Larkdesk.'],
  ] as const)('%s %j', (name, args, says) => {
    expect(callSays(name, 'Larkdesk', args)).toBe(says)
  })

  test('a name that leads with the connection\'s says it once, as the title does', () => {
    expect(callSays('notion-create-pages', 'Notion', { name: 'Q1 plan' })).toBeNull()
    expect(callSays('notion-update-page', 'Notion', { page_id: 'p-1' })).toBe('Update page p-1 in Notion.')
  })

  test('a name it can\'t say in words, or one with nothing to add to the title, says nothing (the card keeps its rows)', () => {
    expect(callSays('x9', 'Larkdesk', {})).toBeNull()
    expect(callSays('a_very_long_tool_name_with_many_words_in_it', 'Larkdesk', {})).toBeNull()
    expect(callSays('notes_write', 'Notes desk', { folder: 'ops', text: 'Hi' })).toBeNull()
    expect(callSays('createCatalogVariants', 'Larkdesk', { variants: [{ sku: 'a' }, { sku: 'b' }, { sku: 'c' }] })).toBeNull()
    expect(callSays('add_internal_note', 'Larkdesk', { body: 'x' })).toBeNull()
    expect(callSays('delete_profiles', 'Larkdesk', { ids: [1, 2] })).toBeNull()
  })

  test('a path ending in what happens is said that way only for a POST: under another method it could say the opposite', () => {
    // DELETE on a schedule unschedules; a GET on a refund reads it.
    expect(callSays('http_request', 'SendGrid', { method: 'DELETE', path: '/v3/marketing/singlesends/0c1f9a2e-77aa-4bd1/schedule' })).toBeNull()
    expect(callSays('http_request', 'Larkdesk', { method: 'GET', path: '/orders/5/refund' })).toBeNull()
    expect(callSays('http_request', 'Larkdesk', { method: 'DELETE', path: '/posts/42/publish' })).toBeNull()
    expect(callSays('http_request', 'Larkdesk', { method: 'POST', path: '/posts/42/publish' })).toBe('Publish post 42 in Larkdesk.')
  })

  test('a name that needs quotes, runs over a line or is too long isn\'t quoted, and the id is said instead', () => {
    for (const name of ['Say "hi"', 'two\nlines', 'x'.repeat(61)]) {
      expect(callSays('create_campaign', 'Larkdesk', { name, campaign_id: 'c-1' })).toBe('Create campaign c-1 in Larkdesk.')
      expect(callSays('create_campaign', 'Larkdesk', { name })).toBeNull()
    }
  })

  // The card text matches the call: whatever the sentence takes from the arguments is exactly what they carry.
  const name = fc.stringMatching(/^[A-Za-z][A-Za-z ]{0,58}[A-Za-z]$/)
  fcTest.prop([name, fc.constantFrom('campaign', 'list', 'segment', 'flow')], { numRuns: runs('default') })(
    'a quoted name is the call\'s own name argument, whole', (called, thing) => {
      const says = callSays(`create_${thing}`, 'Klaviyo', { name: called, other: 1 })
      expect(says).toBe(`Create a ${thing} called “${called.trim()}” in Klaviyo.`)
    },
  )

  fcTest.prop([fc.integer({ min: 2, max: 500 }), fc.constantFrom('messages', 'texts', 'invites')], { numRuns: runs('default') })(
    'a count is the length of the one list the name names, and recipients are the length of theirs', (n, things) => {
      const list = Array.from({ length: n }, (_, i) => ({ i }))
      const to = Array.from({ length: n + 1 }, (_, i) => `p${i}@example.test`)
      expect(callSays(`send_${things}`, 'Klaviyo', { [things]: list, to })).toBe(`Send ${n} ${things} to ${n + 1} recipients in Klaviyo.`)
    },
  )

  fcTest.prop([
    fc.constantFrom('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'get', 'post', 'delete'),
    fc.array(fc.constantFrom('campaigns', 'lists', '123', 'v2', 'members', 'send', '01HXY123ABC', 'api'), { maxLength: 5 }),
    fc.integer({ min: 1, max: 99_999 }),
  ], { numRuns: runs('default') })(
    'a request tool\'s sentence never shows the method or the path, and any id it names is in the path', (method, steps, id) => {
      const path = `/${[...steps, String(id)].join('/')}`
      const says = callSays('http_request', 'Klaviyo', { method, path })
      // No sentence (the card keeps its rows) only when a path's last named step is what happens and the method isn't POST.
      if (says === null) {
        expect(method.toUpperCase()).not.toBe('POST')
        return
      }
      expect(says).not.toMatch(/\b(GET|POST|PUT|PATCH|DELETE)\b|\//)
      expect(says).toMatch(/^[A-Z].* in Klaviyo\.$/)
      for (const token of says.match(/\b\d[\dA-Z]*\b/g) ?? []) expect(path.split('/')).toContain(token)
    },
  )
})
