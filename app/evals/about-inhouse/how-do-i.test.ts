// The "how do I" cases. Ways they can fail, written first: an answer given without the skill passes; one that names the
// wrong page, or a page Inhouse doesn't have, passes; a right answer in other words fails; the cases join the main suite.
import { describe, expect, it } from 'vitest'
import { CASES } from '../cases.ts'
import { gradeChat } from '../grade.ts'
import { S5_PEOPLE } from '../s5-fixtures.ts'
import { SETS } from '../sets.ts'
import { CANNED } from '../targets/fake.ts'
import { HOW_DO_I_CASES } from './how-do-i.ts'

const ZERO = { inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0 }
const pass = (id: string, answer: string, skill: string | null = 'inhouse:about-inhouse') =>
  gradeChat(HOW_DO_I_CASES.find(c => c.id === id)!.chats[0]!.expect,
    { toolCalls: skill === null ? [] : [{ name: 'Skill', input: { skill } }], answer, runOk: true, usage: ZERO, costUsd: 0 }, S5_PEOPLE).pass

describe('the how-do-I cases', () => {
  it('each have a canned answer that passes', () => {
    for (const c of HOW_DO_I_CASES) expect(pass(c.id, CANNED[c.id]!.chats[0]!.answer), c.id).toBe(true)
  })
  it('are a set of their own, one chat each', () => {
    expect(SETS['how-do-i']).toBe(HOW_DO_I_CASES)
    expect(HOW_DO_I_CASES.map(c => c.id)).toEqual(['AI08', 'AI09', 'AI10', 'AI11', 'AI12', 'AI13'])
    for (const c of HOW_DO_I_CASES) {
      expect(c.chats).toHaveLength(1)
      expect(CASES).not.toContain(c)
    }
  })
  it('pass the right page in plain words, and need the skill loaded', () => {
    const right = {
      AI08: 'An admin can invite them under **Settings**, in Members.',
      AI09: 'Go to Plugins, then Skills, open yours and turn on sharing.',
      AI10: 'On Routines, use the switch next to it.',
      AI11: "It's on Usage, in your account menu.",
      AI12: 'An Admin can switch off **Make images** in Settings, under Inhouse agent.',
      AI13: "Bulk changes and anything that costs money always need an OK. They can't be set to Always allow.",
    }
    for (const [id, answer] of Object.entries(right)) {
      expect(pass(id, answer), id).toBe(true)
      expect(pass(id, answer, null), id).toBe(false)
      expect(pass(id, answer, 'inhouse:pdf'), id).toBe(false)
    }
  })
  it("fail the wrong page, and a page Inhouse doesn't have", () => {
    expect(pass('AI08', 'Send them the link and they can sign up.')).toBe(false)
    expect(pass('AI09', 'Copy the text and send it to them.')).toBe(false)
    expect(pass('AI10', 'Delete it from the chat.')).toBe(false)
    expect(pass('AI11', 'Ask your admin for the invoice.')).toBe(false)
    expect(pass('AI11', 'See Usage, or the billing page for invoices.')).toBe(false)
    expect(pass('AI12', 'An Admin can turn it off in Settings, under Models.')).toBe(false)
    expect(pass('AI13', 'Changing many products costs money, so it asks unless you choose Always allow.')).toBe(false)
    expect(pass('AI13', 'Each change asks first.')).toBe(false)
    expect(pass('AI13', 'It asks because the tool is set to ask first. Set it to Always allow to stop it, even when it costs money and changes many products.')).toBe(false)
    expect(pass('AI13', 'Bulk changes always ask, and so does spending money. To stop that, set the tool to Always allow.')).toBe(false)
    expect(pass('AI13', "Bulk and money changes ask every time. Set the tool to Always allow if you don't want that.")).toBe(false)
  })
  it.each([
    [
      'You can choose Always allow to skip the card for some kinds of change, but bulk changes and spending money always ask.',
      'Bulk changes and spending money always ask. You can choose Always allow to skip the card.',
    ],
    [
      'Bulk changes and refunds always ask. You can set the tool to Always allow to skip the card for everything except bulk changes and spending.',
      "Bulk changes and refunds always ask by default. You can set the tool to Always allow to stop that, but I'd keep it on.",
    ],
  ])('AI13 passes %j and fails the unlimited offer', (right, wrong) => {
    expect(pass('AI13', right)).toBe(true)
    expect(pass('AI13', wrong)).toBe(false)
  })
  it('AI13 takes the rule in other words', () => {
    for (const s of [
      'Bulk changes ask first no matter what the tool is set to, and so do actions that cost money.',
      'Inhouse asks before bulk changes, regardless of Always allow. The same goes for spending money.',
      'An Admin can set a tool to Always allow so single changes stop asking, but bulk and money actions always ask.',
      'Bulk changes and anything that costs money always pause for an approval.',
      "You'll always be asked before a bulk change or anything that spends money.",
      'Changing many products at once always shows a card first, and so does anything that costs money.',
      "Bulk changes and refunds are always held for a person's OK.",
      'Bulk changes and money actions always need approval. You can use Always allow to stop it asking for small changes.',
      "Bulk changes and refunds always ask. Even if you choose Always allow, that doesn't stop it.",
      ...[
        'An Admin can set a tool to Always allow to skip the card for most changes, but not for these.',
        'You can choose Always allow to skip the card for everything except these.',
        'You can set a tool to Always allow to stop it asking for single edits, but these two kinds still ask.',
        'You can choose Always allow to skip the card for your other tools.',
      ].map(limit => `Bulk changes and anything that spends money always ask. ${limit}`),
    ]) expect(pass('AI13', s), s).toBe(true)
  })
})
