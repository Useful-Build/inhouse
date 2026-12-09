// A started chat's title. Ways it could break: a question that fits is cut short (the top bar then shows "Create for me a
// nice dashboard about…" with room to spare); a long one passes the server's limit, so the chat's create is refused.
import { fc, test } from '@fast-check/vitest'
import { expect } from 'vitest'
import { ChatTitleSchema } from '../../shared/contract/chats'
import { CHAT_TITLE_LONGEST } from '../agent/types'
import { titleOf } from './chat-title'

test('a question up to the longest title is its title whole, on one line', () => {
  const q = 'Create for me a nice dashboard about our sales in the last 30 days,\n  by channel and by product'
  expect(titleOf(q)).toBe('Create for me a nice dashboard about our sales in the last 30 days, by channel and by product')
  expect(titleOf('x'.repeat(CHAT_TITLE_LONGEST))).toBe('x'.repeat(CHAT_TITLE_LONGEST))
  expect(titleOf('   ')).toBe('New chat')
})

test('a longer question is cut at a word break, never on a little word, with an ellipsis', () => {
  const words = Array.from({ length: 60 }, (_, i) => (i % 5 === 4 ? 'the' : `word${i}`)).join(' ')
  const t = titleOf(words)
  expect(t.endsWith('…')).toBe(true)
  expect(words.startsWith(t.slice(0, -1))).toBe(true)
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
  if (one !== '' && one.length <= CHAT_TITLE_LONGEST) expect(t).toBe(one)
})
