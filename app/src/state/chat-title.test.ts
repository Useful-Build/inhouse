// A started chat's title: one over the server's limit would have the chat's create refused.
import { fc, test } from '@fast-check/vitest'
import { expect } from 'vitest'
import { ChatTitleSchema } from '../../shared/contract/chats'
import { runs } from '../../shared/testing/prop-runs'
import { DEMO_KEEP_WORDS, shortTitleOf } from './chat-title'

test('the longest title is the one the server takes', () => {
  expect(ChatTitleSchema.safeParse('x'.repeat(200)).success).toBe(true)
  expect(ChatTitleSchema.safeParse('x'.repeat(201)).success).toBe(false)
})

// The demo's short title (no model there). Ways it could break: the greeting becomes the title, the request's opening
// ("Can you") stays in it, it ends on a little word or a stop, a short question is changed for nothing, or a later
// answer names the chat again differently.
test.each([
  ['Hey, how are you doing? Can you check for me, is Linear connected and working? Run a test, create an issue, and then remove the issue.', 'Check is Linear connected and working'],
  ['Please draft a reply to the angry customer about the late parcel', 'Draft a reply to the angry'],
  ["Create for me a nice dashboard about this week's numbers, by channel and by product", 'Create a nice dashboard'],
  ['What sold best last week?', 'What sold best last week?'],
  ['what sold best last week?', 'What sold best last week?'],
  ['iPhone cases that sold out', 'iPhone cases that sold out'],
  ['Which products will run out before Black Friday?', 'Which products will run out before Black Friday?'],
  ['Hi! Where is order 4821?', 'Where is order 4821'],
  ['Hi!', 'Hi!'],
  ['   ', 'New Task'],
])('the demo names %j as %j', (q, want) => {
  expect(shortTitleOf(q)).toBe(want)
})

test.prop([fc.string({ maxLength: 300 })], { numRuns: runs('default') })('a demo title is short, never empty, and names itself again the same', q => {
  const t = shortTitleOf(q)
  expect(t.length).toBeGreaterThan(0)
  expect(t.split(' ').length).toBeLessThanOrEqual(DEMO_KEEP_WORDS)
  expect(ChatTitleSchema.safeParse(t).success).toBe(true)
  expect(shortTitleOf(t)).toBe(t)
})
