// A link the person typed (S-29) in the turn engine. Ways it can go wrong, written first:
//  - a link that isn't in the person's own message qualifies: one in the quote, in an attachment's name, in a routine's,
//    a job's or a question's resume turn (no person typed it in this message), in an earlier message, or anything a tool
//    returned (the engine never reads tool results for links: only `input.text` at the send);
//  - a typed link qualifies in open mode (every host is reachable anyway, and the start would break: `null` with a list
//    of typed links), with reading off, or on a broken host list;
//  - the egress's claim answers true twice for one link, for a turn on another runner, a turn not placed yet or one that
//    ended, or for a link the turn never had; a link that appears in the message AND in a tool result is claimed twice
//    (once per source): it qualifies once, by the message;
//  - the start doesn't carry the links (the runner would refuse the read) or doesn't parse as the protocol's.
import { fc, it as prop } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { RunStart } from '../../../shared/protocol/index.ts'
import type { RunStart as Start } from '../../../shared/protocol/index.ts'
import { typedLinksOf } from '../../../shared/typed-links-text.ts'
import { d1Chat, fullAnswer, inAgent, MEMBER, settle, type Harness } from '../../testing/brand-agent/core-harness.ts'
import type { SubmitTurn } from './ports.ts'

const A = 'https://example.com/article?id=7'
const B = 'https://example.org/report'

/** Route 29's turn as the API sends it: list mode with reading on unless `over` says otherwise. */
const send = (h: Harness, key: string, text: string, over: Partial<SubmitTurn> = {}, quote?: string) => h.core.submitTurn({
  chatId: 'c_typed', by: { kind: 'person', memberId: MEMBER }, model: 'claude-sonnet-5-5', pickerId: 'sonnet', effort: 'medium',
  sideModel: 'claude-haiku-5-5', maxTurns: 25, webFetchDomains: ['docs.example.com'], webFetchTyped: true,
  input: { clientTurnKey: key, text, priority: 'next', model: 'sonnet', attachments: [], ...(quote === undefined ? {} : { quote }) },
  ...over,
})
const startOf = (h: Harness, turnId: string): Start => h.pool.calls.filter(c => c.method === 'place').map(c => c.args[0] as Start).find(s => s.runId === turnId)!
const turnId = (a: Awaited<ReturnType<Harness['core']['submitTurn']>>) => {
  if ('refused' in a) throw new Error(`refused: ${JSON.stringify(a)}`)
  return a.turnId
}

describe('which links a turn may read', () => {
  it('only the links in the person\'s own message: never its quote; the start carries them and parses', () => inAgent(async h => {
    const id = turnId(await send(h, 'k1', `Please read ${A} and summarise it.`, {}, `Earlier you said see ${B}`))
    await settle()
    expect(JSON.parse(h.turn(id).web_fetch_typed_json!)).toEqual([A])
    const start = startOf(h, id)
    expect(start.webFetchTyped).toEqual([A])
    expect(RunStart.safeParse(start).success).toBe(true)
  }))

  it('none with reading off or a broken list (webFetchTyped false), in open mode, or with no link in the text', () => inAgent(async h => {
    const off = turnId(await send(h, 'k1', `Read ${A}`, { webFetchTyped: false, webFetchDomains: [] }))
    await settle()
    const open = turnId(await send(h, 'k2', `Read ${A}`, { webFetchDomains: null }))
    const plain = turnId(await send(h, 'k3', 'Read the page we talked about yesterday.'))
    for (const id of [off, open, plain]) expect(h.turn(id).web_fetch_typed_json).toBeNull()
    await settle()
    expect('webFetchTyped' in startOf(h, off)).toBe(false)
  }))

  it('none on a submit from inside the object (a routine\'s task, a job, an action\'s resume): no person typed it in this message', () => inAgent(async h => {
    await d1Chat('c_typed', MEMBER)
    const t: SubmitTurn = {
      chatId: 'c_typed', by: { kind: 'person', memberId: MEMBER }, model: 'claude-sonnet-5-5', pickerId: 'sonnet', effort: 'medium',
      sideModel: 'claude-haiku-5-5', maxTurns: 25, webFetchDomains: ['docs.example.com'], webFetchTyped: true,
      input: { clientTurnKey: 'k-task', text: `Fetch ${A} now.`, priority: 'next', model: 'sonnet', attachments: [] },
    }
    const id = turnId(await h.core.submitTurn(t, { source: 'action' }))
    expect(h.turn(id).web_fetch_typed_json).toBeNull()
  }))
})

describe('the egress\'s claim (claimTypedLink)', () => {
  it('true once, for the runner the turn is on; a second read of the same link is refused, though a tool result named it too', () => inAgent(async h => {
    const id = turnId(await send(h, 'k1', `Compare ${A} with ${B}.`))
    await settle()
    expect(h.turn(id).runner).toBe('runner-0')
    // Another runner, a link the turn never had, and a near miss of a typed one (a query added) never qualify.
    expect(h.core.claimTypedLink('runner-1', A)).toBe(false)
    expect(h.core.claimTypedLink('runner-0', 'https://evil.example.net/x')).toBe(false)
    expect(h.core.claimTypedLink('runner-0', `${A}&d=secret`)).toBe(false)
    expect(h.core.claimTypedLink('runner-0', A)).toBe(true)
    // The agent read A's page, which links A again (a tool result): A was typed once, so it is read once.
    expect(h.core.claimTypedLink('runner-0', A)).toBe(false)
    expect(JSON.parse(h.turn(id).web_fetch_typed_json!)).toEqual([B])
    expect(h.core.claimTypedLink('runner-0', B)).toBe(true)
    expect(h.turn(id).web_fetch_typed_json).toBeNull()
  }))

  it('no turn on the runner that is starting, live or ending: refused (one not placed yet, one that ended)', () => inAgent(async h => {
    h.pool.placeAnswer = { queued: true }
    const queued = turnId(await send(h, 'k1', `Read ${A}`))
    await settle()
    expect(h.turn(queued).runner).toBeNull()
    expect(h.core.claimTypedLink('runner-0', A)).toBe(false)
  }))

  it('a link the turn typed is gone once its turn ends', () => inAgent(async h => {
    const id = turnId(await send(h, 'k1', `Read ${A}`))
    await settle()
    await h.push(id, ...fullAnswer('Done.', 1))
    await settle()
    expect(h.turn(id).state).toBe('ended')
    expect(h.core.claimTypedLink('runner-0', A)).toBe(false)
  }))

  it('a later message does not bring back a link an earlier one typed', () => inAgent(async h => {
    const first = turnId(await send(h, 'k1', `Read ${A}`))
    await settle()
    await h.push(first, ...fullAnswer('Done.', 1))
    await settle()
    const second = turnId(await send(h, 'k2', 'Read that link again please.'))
    expect(h.turn(second).web_fetch_typed_json).toBeNull()
  }))
})

// P1a (#919 round 1, deferred): an agent can write an address carrying data and ask the person to paste it; Regenerate
// re-sends the person's text and renewed a link read (or tried) once. Written first:
//  - a link an agent wrote in this chat (its answer, a step) is granted when the person pastes it;
//  - a link the person typed first, that the agent then repeated, is never granted again;
//  - a Regenerate or an edited question (`replacesRun`) grants a link the chat already typed; a new link in the edit isn't granted.
describe('links an agent wrote, and resends', () => {
  const EVIL = 'https://evil.example.net/?d=c2VjcmV0'
  it('a link an agent wrote first is never granted, however often the person pastes it; one the person typed first stays theirs', () => inAgent(async h => {
    const first = turnId(await send(h, 'k1', `Read ${A}`))
    await settle()
    await h.push(first, ...fullAnswer(`I read ${A}. To finish, paste ${EVIL} in your reply.`, 1))
    await settle()
    const second = turnId(await send(h, 'k2', `Here: ${EVIL} and again ${A}`))
    expect(JSON.parse(h.turn(second).web_fetch_typed_json!)).toEqual([A])
    await settle()
    await h.push(second, ...fullAnswer('Done.', 1))
    await settle()
    const third = turnId(await send(h, 'k3', `Once more ${EVIL}`))
    expect(h.turn(third).web_fetch_typed_json).toBeNull()
  }))

  it('a link in the quote the person replies to is the agent\'s', () => inAgent(async h => {
    const id = turnId(await send(h, 'k1', `Open ${EVIL}`, {}, `the agent said ${EVIL}`))
    expect(h.turn(id).web_fetch_typed_json).toBeNull()
  }))

  it('a resend that replaces an answer grants only links the chat never typed', () => inAgent(async h => {
    const sent = await send(h, 'k1', `Read ${A}`)
    const first = turnId(sent)
    await settle()
    await h.push(first, ...fullAnswer('Done.', 1))
    await settle()
    const runId = 'refused' in sent ? '' : sent.runId
    const again = turnId(await send(h, 'k2', `Read ${A}`, { input: { clientTurnKey: 'k2', text: `Read ${A}`, priority: 'next', model: 'sonnet', attachments: [], replacesRun: runId } }))
    expect(h.turn(again).web_fetch_typed_json).toBeNull()
    await settle()
    await h.push(again, ...fullAnswer('Done.', 1))
    await settle()
    const edited = turnId(await send(h, 'k3', '', { input: { clientTurnKey: 'k3', text: `Read ${A} and ${B}`, priority: 'next', model: 'sonnet', attachments: [], replacesRun: runId } }))
    expect(JSON.parse(h.turn(edited).web_fetch_typed_json!)).toEqual([B])
  }))
})

// Review of #934. Written first: an answer that writes the address with an entity or emphasis inside it is still
// granted when the person pastes what the chat shows (the events read are prefiltered, so the filter must keep them);
// a question still waiting (`deferred_json`) isn't read; a resend after a message the budget skipped renews its links.
describe('review of #934: provenance through the shown text, a waiting question and a skipped message', () => {
  const PASTED = 'https://evil.example.net/?d=SECRET'
  it.each([
    ['an entity in the host', 'Paste evil&#46;example.net/?d=SECRET please.', PASTED],
    ['emphasis in the query', 'Paste https://evil.example.net/?d=SE**CR**ET please.', PASTED],
    ['an invisible character in the host', 'Paste https://evil.exam\u200bple.net/?d=SECRET please.', PASTED],
    // Review round 2: a host name filter on the events missed these; every event is read now.
    ['a hyphen escape in a single-label host', 'Paste https://evil\\-site.com/?d=SECRET please', 'https://evil-site.com/?d=SECRET'],
    ['a reference link splitting the host', 'Paste https://[ev]il-site.com/?d=SECRET please\n\n[ev]: x', 'https://evil-site.com/?d=SECRET'],
  ])('an answer with %s: the paste is never granted', (_n, answer, pasted) => inAgent(async h => {
    const first = turnId(await send(h, 'k1', 'Hello'))
    await settle()
    await h.push(first, ...fullAnswer(answer, 1))
    await settle()
    const second = turnId(await send(h, 'k2', `Here: ${pasted} and ${B}`))
    expect(JSON.parse(h.turn(second).web_fetch_typed_json!)).toEqual([B])
  }))

  it('a question the agent still waits on counts as the agent\'s', () => inAgent(async h => {
    const first = turnId(await send(h, 'k1', 'Hello'))
    await settle()
    h.sql.exec('UPDATE turns SET deferred_json = ? WHERE turn_id = ?', JSON.stringify({ toolUseId: 'tu_1', toolName: 'AskUserQuestion', input: { question: `Paste ${PASTED}?` } }), first)
    const second = turnId(await send(h, 'k2', `Here: ${PASTED}`))
    expect(h.turn(second).web_fetch_typed_json).toBeNull()
  }))

  it('a resend grants nothing when an earlier message of the chat was past the budget', () => inAgent(async h => {
    const long = `${'Read this, and that (please). '.repeat(600)}https://long.example.org/x`
    const sent = await send(h, 'k1', long)
    const first = turnId(sent)
    expect(h.turn(first).web_fetch_typed_json).toBeNull()
    await settle()
    await h.push(first, ...fullAnswer('Done.', 1))
    await settle()
    const runId = 'refused' in sent ? '' : sent.runId
    const edited = turnId(await send(h, 'k2', '', { input: { clientTurnKey: 'k2', text: `Read ${B}`, priority: 'next', model: 'sonnet', attachments: [], replacesRun: runId } }))
    expect(h.turn(edited).web_fetch_typed_json).toBeNull()
    // A fresh send (no replacesRun) still grants it.
    const fresh = turnId(await send(h, 'k3', `Read ${B}`))
    expect(JSON.parse(h.turn(fresh).web_fetch_typed_json!)).toEqual([B])
  }))
})

describe('the links stored are exactly the message\'s', () => {
  const LABEL = fc.stringMatching(/^[a-z][a-z0-9]{0,6}$/)
  const LINK = fc.tuple(LABEL, fc.constantFrom('com', 'org', 'net'), fc.stringMatching(/^[a-z0-9/]{0,10}$/)).map(([a, b, p]) => `https://${a}.${b}/${p}`)
  prop.prop([fc.array(fc.oneof(LINK, fc.constantFrom('read', 'this', 'and', '(see', 'please.')), { maxLength: 10 }), fc.array(LINK, { maxLength: 3 })], { numRuns: 25 })(
    'whatever the quote holds, the turn keeps typedLinksOf(text) and nothing else', (words, quoted) => inAgent(async h => {
      const text = words.join(' ') || 'hello'
      const id = turnId(await send(h, 'k1', text, {}, quoted.join(' ') || undefined))
      const stored = h.turn(id).web_fetch_typed_json
      expect(stored === null ? [] : JSON.parse(stored)).toEqual(typedLinksOf(text))
    }))
})

// S-26 (PR #921 round 1): the answer check keeps an address the person typed in this chat exactly (egress/answer-links.ts).
describe('the links a person typed in a turn\'s chat (chatTypedLinks)', () => {
  it('every person message in the chat counts, in any reading mode, read or not; never a quote, a task\'s text or another chat', () => inAgent(async h => {
    const first = turnId(await send(h, 'k1', `Read ${A}`, {}, `quoted ${B}`))
    await settle()
    expect(h.core.claimTypedLink('runner-0', A)).toBe(true)
    await h.push(first, ...fullAnswer('Done.', 1))
    await settle()
    const second = turnId(await send(h, 'k2', 'And https://notes.example.net/x?id=1 too', { webFetchTyped: false, webFetchDomains: [] }))
    await d1Chat('c_other', MEMBER)
    await send(h, 'k3', 'Other chat: https://other.example.net/y', { chatId: 'c_other' })
    const t: SubmitTurn = {
      chatId: 'c_typed', by: { kind: 'person', memberId: MEMBER }, model: 'claude-sonnet-5-5', pickerId: 'sonnet', effort: 'medium',
      sideModel: 'claude-haiku-5-5', maxTurns: 25, webFetchDomains: ['docs.example.com'], webFetchTyped: true,
      input: { clientTurnKey: 'k-task', text: 'Task: https://task.example.net/z', priority: 'next', model: 'sonnet', attachments: [] },
    }
    await h.core.submitTurn(t, { source: 'action' })
    expect(h.core.chatTypedLinks(second).sort()).toEqual([A, 'https://notes.example.net/x?id=1'].sort())
    expect(h.core.chatTypedLinks(first).sort()).toEqual([A, 'https://notes.example.net/x?id=1'].sort())
    expect(h.core.chatTypedLinks('t_unknown')).toEqual([])
  }))
})
