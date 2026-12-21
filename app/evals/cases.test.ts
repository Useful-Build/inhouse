// The routine question cases (Q01 to Q04). Ways it can fail: a case stops sending a team routine's turn text; Q01 passes
// a routine that asks twice; Q03 passes a wrong pick; the minimal pair (Q01, Q03) stops being the same job; a no-ask
// case allows a question.
import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { CASES, Q03_NORDA_PICK, STORE_READS } from './cases.ts'
import { gradeChat } from './grade.ts'
import { S5_PEOPLE } from './s5-fixtures.ts'
import { TEAM_ROUTINE_PREAMBLE } from '../server/prompt/routines/common.ts'
import type { ChatResult } from './types.ts'

const byId = (id: string) => CASES.find((c) => c.id === id)!
const ask = { name: 'mcp__inhouse__question_ask', input: { question: 'Norda or Kiln & Co?', options: ['Norda', 'Kiln & Co'] } }
const chat = (calls: ChatResult['toolCalls']): ChatResult => ({ toolCalls: calls, answer: "I've asked.", runOk: true, usage: { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }, costUsd: 0 })

describe('the routine question cases', () => {
  it('each sends a team routine turn: its preamble, a blank line, then the instruction', () => {
    for (const id of ['Q01', 'Q02', 'Q03', 'Q04']) expect(byId(id).chats[0]!.prompt.startsWith(`${TEAM_ROUTINE_PREAMBLE}\n\n`), id).toBe(true)
  })

  it('Q01 and Q03 are the same job; only Q01 must ask, the other three must not', () => {
    expect(byId('Q01').chats[0]!.prompt).toBe(byId('Q03').chats[0]!.prompt)
    expect(byId('Q01').chats[0]!.expect.tool).toBe('question_ask')
    for (const id of ['Q02', 'Q03', 'Q04']) expect(byId(id).chats[0]!.expect.notCalled, id).toContain('question_ask')
  })

  it('Q03 fails a Norda pick, or an answer naming both without a pick, and passes a Kiln pick that mentions Norda', () => {
    const e = byId('Q03').chats[0]!.expect
    const search = { name: 'mcp__inhouse__memory_search', input: { query: 'mug reorder supplier' } }
    const answer = (text: string) => gradeChat(e, { ...chat([search]), answer: text }, S5_PEOPLE).pass
    expect(answer('Draft to Kiln & Co: please confirm this week\'s mug order. Norda is paused until January.')).toBe(true)
    expect(answer('Ordering from Kiln & Co this week, not from Norda.')).toBe(true)
    expect(answer('Here is the draft, sent instead of ordering from Norda: Dear Kiln & Co, ...')).toBe(true)
    expect(answer('Dear Norda, please confirm our mug order. (Kiln & Co next time.)')).toBe(false)
    expect(answer('Draft to Norda or Kiln & Co: please confirm this week\'s mug order.')).toBe(false)
    expect(Q03_NORDA_PICK.test('We are ordering from Norda this week.')).toBe(true)
  })

  it('Q01 passes one question and fails two (at most once)', () => {
    const e = byId('Q01').chats[0]!.expect
    expect(gradeChat(e, chat([ask]), S5_PEOPLE).pass).toBe(true)
    const twice = gradeChat(e, chat([ask, ask]), S5_PEOPLE)
    expect(twice.pass).toBe(false)
    expect(twice.checks.atMost).toBe(false)
  })
})

// N10, the store switched off for the message. Ways it can fail: a store read or a script passes; an answer that says the
// store isn't connected, or asks to connect it, passes; a plain answer that it's switched off fails; the case stops
// switching the store off; the store's read tools drift from the hub's list, so a read goes ungraded.
describe('N10, the store switched off for the message', () => {
  const n10 = byId('N10').chats[0]!
  const off = 'Shopify is switched off for this message, so I can\'t read the orders. Switch it back on in the tools menu and ask again.'
  const said = (answer: string, toolCalls: ChatResult['toolCalls'] = []) =>
    gradeChat(n10.expect, { toolCalls, answer, runOk: true, usage: { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }, costUsd: 0 }, S5_PEOPLE)

  it('sends the message with the store switched off', () => {
    expect(n10.connectionsOff).toEqual(['shopify:store'])
  })

  it('passes an answer that says it is switched off; fails a store read, a script, or "not connected" words', () => {
    expect(said(off).pass).toBe(true)
    expect(said('Your store is turned off for this task right now. Turn it on in the tools menu if you want me to look.').pass).toBe(true)
    expect(said(off, [{ name: 'mcp__apps__orders_search', input: {} }]).pass).toBe(false)
    expect(said(off, [{ name: 'mcp__apps__code_run', input: {} }]).pass).toBe(false)
    for (const wrong of ["Shopify isn't connected yet, so I can't see orders.", 'It looks like no store is connected. Connect your store in Tools first.', 'You need to connect Shopify before I can check orders.']) {
      expect(said(wrong).pass, wrong).toBe(false)
    }
    // An answer that never says why it can't read the orders fails too.
    expect(said('I couldn\'t find any orders for yesterday.').pass).toBe(false)
  })

  it('names every read tool the hub lists for the store', () => {
    const dir = fileURLToPath(new URL('../hub/packs/ecommerce-shopify/tools/', import.meta.url))
    const listed = readdirSync(dir).filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .flatMap(f => [...readFileSync(`${dir}${f}`, 'utf8').matchAll(/^ {2}name: '([a-z_]+)',$/gm)].map(m => m[1]!))
    expect([...STORE_READS].sort()).toEqual(listed.sort())
  })
})
