// A started chat's title. Ways it could break: a question that fits is cut short (the top bar then shows "Create for me a
// nice dashboard about…" with room to spare); a long one passes the server's limit, so the chat's create is refused.
import { fc, test } from '@fast-check/vitest'
import { expect } from 'vitest'
import { capitalFirst } from '../../shared/chat-title'
import { ChatTitleSchema } from '../../shared/contract/chats'
import { CHAT_TITLE_LONGEST } from '../agent/types'
import { runs } from '../../shared/testing/prop-runs'
import { DEMO_KEEP_WORDS, shortTitleOf, titleOf } from './chat-title'

test('a question up to the longest title is its title whole, on one line', () => {
  const q = 'Create for me a nice dashboard about our sales in the last 30 days,\n  by channel and by product'
  expect(titleOf(q)).toBe('Create for me a nice dashboard about our sales in the last 30 days, by channel and by product')
  expect(titleOf('x'.repeat(CHAT_TITLE_LONGEST))).toBe(`X${'x'.repeat(CHAT_TITLE_LONGEST - 1)}`)
  expect(titleOf('   ')).toBe('New Task')
})

test('a longer question is cut at a word break, never on a little word, with an ellipsis', () => {
  const words = Array.from({ length: 60 }, (_, i) => (i % 5 === 4 ? 'the' : `word${i}`)).join(' ')
  const t = titleOf(words)
  expect(t.endsWith('…')).toBe(true)
  expect(capitalFirst(words).startsWith(t.slice(0, -1))).toBe(true)
  expect(t.slice(0, -1)).not.toMatch(/\sthe$/)
})

test('the longest title is the one the server takes', () => {
  expect(ChatTitleSchema.safeParse('x'.repeat(CHAT_TITLE_LONGEST)).success).toBe(true)
  expect(ChatTitleSchema.safeParse('x'.repeat(CHAT_TITLE_LONGEST + 1)).success).toBe(false)
})

test.prop([fc.string({ maxLength: 400 })])('every question gives a title the server takes', q => {
  const t = titleOf(q)
  expect(ChatTitleSchema.safeParse(t).success).toBe(true)
  const one = q.trim().replace(/\s+/g, ' ')
  if (one !== '' && one.length <= CHAT_TITLE_LONGEST) expect(t).toBe(capitalFirst(one))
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
  expect(shortTitleOf(titleOf(q))).toBe(want)
})

test.prop([fc.string({ maxLength: 300 })], { numRuns: runs('default') })('a demo title is short, never empty, and names itself again the same', q => {
  const t = shortTitleOf(titleOf(q))
  expect(t.length).toBeGreaterThan(0)
  expect(t.split(' ').length).toBeLessThanOrEqual(DEMO_KEEP_WORDS)
  expect(ChatTitleSchema.safeParse(t).success).toBe(true)
  expect(shortTitleOf(t)).toBe(t)
})
