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

  test('recipients are everyone the message goes to, cc and bcc too, and a list it can\'t count says nothing', () => {
    const one = ['a@example.test']
    expect(callSays('send_email', 'Acme', { to: one, bcc: ['b@example.test'], body: 'Hi' })).toBe('Send an email to 2 recipients in Acme.')
    expect(callSays('send_email', 'Acme', { to: one, cc: ['b@example.test', 'c@example.test'], bcc_emails: ['d@example.test'] })).toBe('Send an email to 4 recipients in Acme.')
    expect(callSays('send_email', 'Acme', { to: one, cc: [], bcc: null })).toBe('Send an email to 1 recipient in Acme.')
    // One entry that may be several people, a single string, and two lists that may name the same people.
    expect(callSays('send_email', 'Acme', { to: one, bcc: 'b@example.test, c@example.test' })).toBeNull()
    expect(callSays('send_email', 'Acme', { to: ['a@example.test, b@example.test'] })).toBeNull()
    expect(callSays('send_email', 'Acme', { to: one, cc: [{ list: 'vip' }] })).toBeNull()
    expect(callSays('send_email', 'Acme', { to: one, recipients: one })).toBeNull()
  })

  test('a number of recipients is said only when it is sure to be all of them', () => {
    const say = (args: Record<string, unknown>) => callSays('send_email', 'Acme', { subject: 'Hi', ...args })
    const a = 'a@example.test', b = 'b@example.test', c = 'c@example.test'
    for (const args of [
      { to_email: a, cc: [b] }, { to_emails: [a, b], bcc: [c] }, { toRecipients: [a, b], ccRecipients: [c] }, { segment_id: 's1', bcc: [a] }, { list_ids: ['l1'], to: [a] },
      { recipients: [a], additional_recipients: [b] }, { message: { to: [a, b] }, cc: [c] }, { cc: [a] }, { to: [a, a.toUpperCase()] }, { to: ['vip-customers'] }, { to: [a], destinations: [b] },
    ]) expect(say(args), JSON.stringify(args)).toBeNull()
    // Who it is from and where replies go are no recipients.
    expect(say({ to: [a], from_email: b, reply_to: c })).toBe('Send an email called “Hi” to 1 recipient in Acme.')
    expect(say({ to: [a, '+15550100200'] })).toBe('Send an email called “Hi” to 2 recipients in Acme.')
  })

  test('a call on a list of things never reads as one of them', () => {
    expect(callSays('cancel_order', 'Acme', { order_ids: [1, 2, 3], notify_customer: true })).toBeNull()
    expect(callSays('close_ticket', 'Acme', { ids: [1, 2], notify_customer: true })).toBeNull()
    expect(callSays('close_ticket', 'Acme', { ids: '1,2', notify_customer: true })).toBeNull()
    expect(callSays('cancel_order', 'Acme', { orders: ['1', '2'], notify_customer: true })).toBeNull()
    expect(callSays('order_cancel', 'Acme', { order_ids: [1, 2], notify_customer: true })).toBeNull()
    expect(callSays('cancel_order', 'Acme', { id: 7, order_ids: [1, 2] })).toBeNull()
    // Its own count, or a list of something else, is still said.
    expect(callSays('cancel_order', 'Acme', { orders: [{ id: 1 }, { id: 2 }], notify_customer: true })).toBe('Cancel 2 orders in Acme. It notifies the customer.')
    expect(callSays('create_campaign', 'Acme', { name: 'Promo', segment_ids: [1, 2] })).toBe('Create a campaign called “Promo” in Acme.')
  })

  test('a request it can\'t say has no sentence from the tool\'s name either', () => {
    expect(callSays('api_request', 'Acme', { method: 'POST', path: '/v1/send-email', to: ['a@example.test', 'b@example.test'] })).toBeNull()
    expect(callSays('update_record', 'Acme', { method: 'POST', path: '/v1/send-email', id: 7 })).toBeNull()
    expect(callSays('http_request', 'Acme', { method: 'POST', path: '/v1/send-email', notify_customer: false })).toBeNull()
    expect(callSays('api_request', 'Acme', { path: '/orders/5', notify_customer: false })).toBeNull()
    expect(callSays('api_request', 'Acme', { method: 'PURGE', path: '/orders/5', notify_customer: false })).toBeNull()
  })

  test('a POST is said only when it adds to a collection, or does one plain thing to one thing', () => {
    const says = (method: string, path: string) => callSays('http_request', 'Acme', { method, path })
    for (const path of ['/api/campaign-send-jobs', '/v3/email-campaigns/12/send', '/v1/payment_intents/pi_1/confirm', '/v1/payment_intents/pi_123abc/confirm', '/v1/invoices/in_1/pay', '/v1/invoices/in_123abc/pay',
      '/orders/bulk-cancel', '/orders/cancel', '/chat.delete', '/messages:send', '/orders/5/void', '/orders/1001/fulfill', '/graphql', '/x/graphql.json', '/v1/email-send', '/test-send', 'chat.postMessage', '/payments', '/messages', '/campaigns/12', '/']) {
      expect(says('POST', path), path).toBeNull()
    }
    expect(says('POST', '/lists/5/members')).toBe('Add to members of list 5 in Acme.')
    expect(says('POST', '/campaigns/12/send')).toBe('Send campaign 12 in Acme.')
    for (const [method, path] of [['DELETE', '/campaigns/12/actions'], ['PUT', '/orders/5/void'], ['DELETE', '/order-items/5']] as const) expect(says(method, path), path).toBeNull()
    expect(says('PATCH', '/orders/5/status')).toBe('Change status of order 5 in Acme.')
  })

  test('a path the sentence can\'t say whole says nothing: what happens sits earlier in it, an id has no name, or a POST runs something', () => {
    const says = (method: string, path: string) => callSays('http_request', 'Acme', { method, path })
    for (const path of ['/v1/send/email', '/v1/send-email', '/send', '/messages/send/123', '/campaigns/12/triggers', '/orders/5/refunds', '/workflows/7/run']) {
      expect(says('POST', path), path).toBeNull()
    }
    for (const path of ['/campaigns/12/actions/34', '/campaigns/12/34', '/campaigns/{campaign_id}']) expect(says('DELETE', path), path).toBeNull()
    // A call it can say whole still is.
    expect(says('GET', '/campaigns/12/triggers')).toBe('Read triggers of campaign 12 in Acme.')
    expect(says('DELETE', '/campaigns/12/variants/34')).toBe('Delete variant 34 in Acme.')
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

  // Its steps, by what the sentence can do with each: a plural collection, a thing that isn't one, what happens, an id, nothing.
  const COLLECTIONS = ['campaigns', 'lists', 'members', 'orders']
  const OTHERS = ['graphql', 'pay', 'void', 'status', 'send-email', 'email-campaigns', 'chat.delete', 'messages:send', 'pi_1']
  const IDS = ['123', '01HXY123ABC', '7']
  fcTest.prop([
    fc.constantFrom('GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'get', 'post', 'delete'),
    fc.array(fc.constantFrom(...COLLECTIONS, ...OTHERS, ...IDS, 'v2', 'send', 'api', 'actions'), { minLength: 1, maxLength: 6 }),
  ], { numRuns: runs('default') })(
    'a request tool\'s sentence never shows the method or the path, and any id it names is in the path', (method, steps) => {
      const says = callSays('http_request', 'Klaviyo', { method, path: `/${steps.join('/')}` })
      const post = method.toUpperCase() === 'POST'
      // What a POST may say, and so must: every step reads as one plain word, each id follows one, nothing before the last step
      // is itself what happens, and it ends in a
      // collection, or in "send" on one thing named by its id. Anything else has no sentence.
      const real = steps.filter(s => s !== 'v2' && s !== 'api')
      const idsNamed = steps.every((s, i) => !IDS.includes(s) || [...COLLECTIONS, ...OTHERS.slice(0, 4), 'send'].includes(steps[i - 1] ?? ''))
      const body = real.filter(s => s !== 'actions')
      const last = body.at(-1) ?? ''
      const sure = idsNamed && real.at(-1) !== 'actions' && body.slice(0, -1).every(s => [...COLLECTIONS, ...IDS, 'graphql', 'status'].includes(s))
        && (COLLECTIONS.includes(last) || (last === 'send' && IDS.includes(body.at(-2) ?? '')))
      if (post) expect(says !== null, steps.join('/')).toBe(sure)
      if (steps.some(s => OTHERS.slice(4).includes(s)) || !idsNamed) expect(says, steps.join('/')).toBeNull()
      if (says === null) return
      expect(says).not.toMatch(/\b(GET|POST|PUT|PATCH|DELETE)\b|\//)
      expect(says).toMatch(/^[A-Z].* in Klaviyo\.$/)
      for (const token of says.match(/\b\d[\dA-Z]*\b/g) ?? []) expect(steps).toContain(token)
    },
  )

  const address = fc.integer({ min: 0, max: 40 }).map(n => `p${n}@example.test`)
  const several = fc.oneof(address, fc.array(address, { maxLength: 5 }), fc.array(address, { minLength: 2, maxLength: 3 }).map(l => l.join(', ')), fc.array(address.map(email => ({ email })), { maxLength: 3 }))
  const KEYS = ['to', 'cc', 'bcc', 'recipients', 'to_email', 'to_emails', 'toRecipients', 'ccRecipients', 'additional_recipients', 'emails', 'destination', 'message', 'segment_id']
  fcTest.prop([fc.dictionary(fc.constantFrom(...KEYS), several, { maxKeys: 4 }), fc.option(fc.constantFrom('to', 'cc', 'bcc')), several], { numRuns: runs('default') })(
    'the number of recipients said is never lower than the addresses in the call', (args, nestedKey, nested) => {
      const call = nestedKey === null ? args : { ...args, options: { [nestedKey]: nested } }
      const said = /to (\d+) recipients?/.exec(callSays('send_email', 'Klaviyo', call) ?? '')
      if (said === null) return
      expect(Number(said[1])).toBeGreaterThanOrEqual((JSON.stringify(call).match(/@/g) ?? []).length)
      expect(call).not.toHaveProperty('segment_id')
    },
  )
})
