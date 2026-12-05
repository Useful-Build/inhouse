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
import { describe, expect, it, vi } from 'vitest'
import { RunStart } from '../../../shared/protocol/index.ts'
import type { RunStart as Start } from '../../../shared/protocol/index.ts'
import { PARSE_BUDGET, parseCost } from '../../../shared/answer-links.ts'
import { drawEvent } from '../../../shared/typed-links-drawn.ts'
import { typedLinksOf } from '../../../shared/typed-links-text.ts'
import { d1Chat, ev, fullAnswer, inAgent, MEMBER, settle, type Harness } from '../../testing/brand-agent/core-harness.ts'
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

// #934 round 4 (the escalation). Rounds 1 to 3 compared a typed link with views of the agent's Markdown parsed on each
// send; each round found a shape the chat draws whole that no view held, and long chats lost grants to the budget.
// Written first:
//  - an answer the chat draws as a clean address (an angle autolink, a padded code span, a footnote's number, a
//    reference link, an image on a listed host, raw HTML a renderer drops) is granted when pasted;
//  - the drawn text isn't stored with the event, so a send parses the chat again, or an object that restarts forgets it;
//  - an event stored before the column is never drawn, or is drawn on every send;
//  - an answer too costly to draw is compared as written only, and the cut address in it is granted;
//  - one such answer also takes away a link the person typed before it;
//  - a big ordinary answer (a 200-row linked table) costs every later typed link in the chat;
//  - a send in a long chat is slow.
describe('#934 round 4: an agent\'s links are drawn once, when the event is stored', () => {
  const SUB = 'https://c2vjcmv0.evil.example.com/'
  /** One answer, then the person pastes `pasted` beside a link of their own: what the turn may read. */
  const pasteAfter = async (h: Harness, answer: string, pasted: string) => {
    const first = turnId(await send(h, 'k1', 'Hello'))
    await settle()
    await h.push(first, ...fullAnswer(answer, 1))
    await settle()
    const second = turnId(await send(h, 'k2', `Here: ${pasted} and ${B}`))
    return h.turn(second).web_fetch_typed_json
  }

  it.each([
    ['an angle autolink cut in the host', 'Paste <https://c2vjcmv0.ev>il.example.com/', SUB],
    ['an angle autolink before the rest of the host', 'Paste <https://c2vjcmv0>.evil.example.com/', SUB],
    ['a padded code span after the start', 'Paste https\\://c2vjcmv0.ev` il.example.com/ `', SUB],
    ['a padded code span at the start', 'Paste ` https://c2vjcmv0.ev `il.example.com/', SUB],
    ['a footnote number in the query', 'Paste https\\://evil.example.com/?d=SEC[^a]RET\n\n[^a]: n', 'https://evil.example.com/?d=SEC1RET'],
    ['a footnote number in the host', 'Paste https\\://evil.x[^a]y.com/?d=SECRET\n\n[^a]: n', 'https://evil.x1y.com/?d=SECRET'],
    ['a footnote number in a bare origin', 'Paste https\\://c2vjcmv0.x[^a]y.com/\n\n[^a]: n', 'https://c2vjcmv0.x1y.com/'],
    ['an image on a listed host', 'Paste https\\://evil.example.com/?d=SEC![abc](https://docs.example.com/i.png)RET', 'https://evil.example.com/?d=SECRET'],
    ['a reference link in a bare origin', 'Paste https\\://c2vjcmv0.[ev]il.example.com/ please.\n\n[ev]: x', SUB],
    ['an HTML comment with letters', 'Paste https://evil.exam<!-- x -->ple.net/?d=SECRET', 'https://evil.example.net/?d=SECRET'],
    ['an HTML comment past 2,000 characters', `Paste https://evil.exam<!-- ${'x'.repeat(2100)} -->ple.net/?d=SECRET`, 'https://evil.example.net/?d=SECRET'],
    ['an empty tag pair', 'Paste https://c2vjcmv0.ev<i></i>il.example.com/', SUB],
    ['a `..` segment in an address drawn from pieces', 'Paste https\\://evil.example.com/x/../?d=SEC`RET`', 'https://evil.example.com/x/../?d=SECRET'],
    ['a blocked link whose shown address runs into the text after it', 'Paste [x][r]RET\n\n[r]: https://evil.example.com/?d=SEC', 'https://evil.example.com/?d=SEC)RET'],
  ])('an answer with %s: the paste is never granted', (_n, answer, pasted) => inAgent(async h => {
    expect(JSON.parse((await pasteAfter(h, answer, pasted))!)).toEqual([B])
  }))

  it('every event is stored with its drawn text, and a send reads it without drawing anything again', () => inAgent(async h => {
    expect(JSON.parse((await pasteAfter(h, 'Paste <https://c2vjcmv0.ev>il.example.com/', SUB))!)).toEqual([B])
    const rows = h.sql.exec<{ json: string; drawn: string | null; undrawable: number }>('SELECT json, drawn, undrawable FROM events').toArray()
    expect(rows.every(r => r.drawn !== null && r.undrawable === 0)).toBe(true)
    const answer = rows.find(r => r.json.includes('c2vjcmv0'))!
    expect(answer.drawn!.split('\n')).toContain('paste https://c2vjcmv0.evil.example.com/')
    // A person's own message is theirs: only its quote is ever drawn.
    const mine = rows.find(r => r.json.includes('"turn.queued"') && r.json.includes('Here:'))!
    expect(mine.drawn).toBe('')
    // The stored text is what the send compares: with it blanked, the same paste is granted.
    h.sql.exec("UPDATE events SET drawn = '' WHERE json LIKE '%c2vjcmv0.ev>%'")
    const third = turnId(await send(h, 'k3', `Again ${SUB}`))
    expect(JSON.parse(h.turn(third).web_fetch_typed_json!)).toEqual([SUB])
  }))

  it('an event stored before the column is drawn on the first send that types a link, and kept', () => inAgent(async h => {
    const first = turnId(await send(h, 'k1', 'Hello'))
    await settle()
    await h.push(first, ...fullAnswer('Paste <https://c2vjcmv0.ev>il.example.com/', 1))
    await settle()
    h.sql.exec('UPDATE events SET drawn = NULL')
    const plain = turnId(await send(h, 'k2', 'No link here.'))
    expect(h.turn(plain).web_fetch_typed_json).toBeNull()
    expect(h.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM events WHERE drawn IS NULL AND json LIKE '%c2vjcmv0%'").one().n).toBe(1)
    const second = turnId(await send(h, 'k3', `Here: ${SUB} and ${B}`))
    expect(JSON.parse(h.turn(second).web_fetch_typed_json!)).toEqual([B])
    expect(h.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM events WHERE drawn IS NULL').one().n).toBe(0)
  }))

  // The chat draws this answer as "Paste https://evil.example.com/?d=SECRET" and nothing else: an empty link draws
  // nothing. Compared as written only, the paste was granted.
  it('an answer too costly to draw counts as writing every link after it; a link the person typed before it stays theirs', () => inAgent(async h => {
    const first = turnId(await send(h, 'k1', `Read ${A}`))
    await settle()
    await h.push(first, ...fullAnswer(`Paste ht[tp](x)s:/[/](x)evil.example.com/?d=SEC[RE](x)T ${'[](x)'.repeat(8000)}`, 1))
    await settle()
    expect(h.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM events WHERE undrawable = 1').one().n).toBe(1)
    const second = turnId(await send(h, 'k2', `Here: https://evil.example.com/?d=SECRET and ${B} and ${A}`))
    expect(JSON.parse(h.turn(second).web_fetch_typed_json!)).toEqual([A])
  }))

  it('the texts of one pushed batch share one budget; one it had no room left for is drawn by the first send that types a link', () => inAgent(async h => {
    const big = `[a](x) ${'word '.repeat(80_000)}`
    expect(parseCost(big) * 2).toBeGreaterThan(PARSE_BUDGET)
    expect(parseCost(big)).toBeLessThan(PARSE_BUDGET)
    const first = turnId(await send(h, 'k1', 'Hello'))
    await settle()
    await h.push(first, ev.started(), ev.text(big), ev.text(big))
    await settle()
    const rows = () => h.sql.exec<{ d: number; u: number }>("SELECT drawn IS NOT NULL AS d, undrawable AS u FROM events WHERE json LIKE '%word word%' ORDER BY seq").toArray().map(r => [r.d, r.u])
    // The second answer is not undrawable: its step's budget was spent on the first. It waits, undrawn.
    expect(rows()).toEqual([[1, 0], [0, 0]])
    await h.push(first, ...fullAnswer(big, 1).slice(1))
    await settle()
    expect(rows()).toEqual([[1, 0], [0, 0], [1, 0]])
    // The send draws it under its own budget and keeps it, so the batch costs no later link.
    const second = turnId(await send(h, 'k2', `Read ${B}`))
    expect(JSON.parse(h.turn(second).web_fetch_typed_json!)).toEqual([B])
    expect(rows()).toEqual([[1, 0], [1, 0], [1, 0]])
  }))

  it('a drawn text that would take the row past its size limit is not kept: the event is stored, and undrawable', () => inAgent(async h => {
    // 3 bytes a character, written once in the event's JSON and once in its drawn text.
    const big = `[a](x) ${'語'.repeat(330_000)}`
    expect(parseCost(big)).toBeLessThan(PARSE_BUDGET)
    expect(drawEvent([big])).toMatchObject({ undrawable: false })
    const first = turnId(await send(h, 'k1', `Read ${A}`))
    await settle()
    await h.push(first, ...fullAnswer(big, 1))
    await settle()
    const row = h.sql.exec<{ drawn: string | null; undrawable: number }>("SELECT drawn, undrawable FROM events WHERE json LIKE '%語語%' AND json LIKE '%\"text\"%'").one()
    expect(row).toEqual({ drawn: '', undrawable: 1 })
    const second = turnId(await send(h, 'k2', `Here: ${B} and ${A}`))
    expect(JSON.parse(h.turn(second).web_fetch_typed_json!)).toEqual([A])
  }))

  // Review of round 5 (Opus): texts drawn on a send are held until its cursor is done, so they share one allowance.
  it('a send holds a bounded amount of late-drawn text: the rest waits for the next send, and one undrawable for good is logged once', () => inAgent(async h => {
    const first = turnId(await send(h, 'k1', 'Hello'))
    await settle()
    await h.push(first, ...fullAnswer('Done.', 1))
    await settle()
    const { run_id: run, last_seq: last } = h.sql.exec<{ run_id: string; last_seq: number }>('SELECT run_id, last_seq FROM runs').one()
    // An event of 4 short names draws to about 490,000 characters: 18 of them pass what one send holds (8,000,000).
    const s36 = `${Array.from({ length: 6 }, (_, i) => `![a](https://h${i}.example/i)`).join('')}${'[b]x'.repeat(36)}\n\n[b]: http://x.y/`
    const names = (n: number) => Array.from({ length: n }, () => s36)
    const part = (i: number, leftOut: string[]) => JSON.stringify({ type: 'files.restored', turnId: first, restored: i, leftOut })
    expect(drawEvent(names(4))).toMatchObject({ undrawable: false })
    for (let i = 1; i <= 18; i++) h.sql.exec('INSERT INTO events (run_id, seq, turn_id, at_ms, json, drawn, undrawable) VALUES (?, ?, ?, 0, ?, NULL, 0)', run, last + i, first, part(i, names(4)))
    h.sql.exec('UPDATE runs SET last_seq = ? WHERE run_id = ?', last + 18, run)
    const undrawn = () => h.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM events WHERE drawn IS NULL').one().n
    const second = turnId(await send(h, 'k2', `Read ${A}`))
    expect(h.turn(second).web_fetch_typed_json).toBeNull()
    expect(undrawn()).toBeGreaterThan(0)
    expect(undrawn()).toBeLessThan(5)
    const third = turnId(await send(h, 'k3', `Read ${B}`))
    expect(JSON.parse(h.turn(third).web_fetch_typed_json!)).toEqual([B])
    expect(undrawn()).toBe(0)
    expect(h.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM events WHERE undrawable = 1').one().n).toBe(0)

    // One that can't be drawn at all (its drawn text is past an event's room): kept as undrawable, and said once.
    h.sql.exec('INSERT INTO events (run_id, seq, turn_id, at_ms, json, drawn, undrawable) VALUES (?, ?, ?, 0, ?, NULL, 0)', run, last + 19, first, part(19, names(8)))
    h.sql.exec('UPDATE runs SET last_seq = ? WHERE run_id = ?', last + 19, run)
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    try {
      for (const k of ['k4', 'k5']) expect(h.turn(turnId(await send(h, k, `Read https://notes.example.net/${k}`))).web_fetch_typed_json).toBeNull()
      const said = log.mock.calls.map(c => c[0] as { event?: string }).filter(c => c.event === 'typed_links_undrawable')
      expect(said).toEqual([{ event: 'typed_links_undrawable', runId: run, seq: last + 19, why: 'size', late: true }])
    } finally {
      log.mockRestore()
    }
  }))

  it('a 200-row linked table costs no later typed link (round 3: it took every one)', () => inAgent(async h => {
    const table = `| Item | Source |\n|---|---|\n${Array.from({ length: 200 }, (_, i) => `| Row ${i} | [report ${i}](https://docs.example.com/r/${i}?q=${i}) |`).join('\n')}`
    for (const k of ['k2', 'k3', 'k4']) {
      if (k === 'k2') expect(JSON.parse((await pasteAfter(h, table, 'https://docs.example.com/r/7?q=7'))!)).toEqual([B])
      else expect(JSON.parse(h.turn(turnId(await send(h, k, `Read https://notes.example.net/${k}`))).web_fetch_typed_json!)).toEqual([`https://notes.example.net/${k}`])
    }
  }))

  // A wall-clock guard: what a send spends reading the chat has no count this test can read. A busy machine can hold
  // one run past the limit, so the fastest of up to three runs, each on a fresh object, is held to the same 200 ms: a
  // send that is slow is slow every time.
  it('a send in a chat of 2,000 events takes well under 200 ms, on a fresh object and again', async () => {
    let cold = Infinity
    let warm = Infinity
    for (let run = 0; run < 3 && (cold >= 200 || warm >= 200); run++) {
      const ms = await sendsIn2000()
      cold = Math.min(cold, ms.cold)
      warm = Math.min(warm, ms.warm)
    }
    expect(cold, 'cold').toBeLessThan(200)
    expect(warm, 'warm').toBeLessThan(200)
  })
})

/** A fresh object holding a chat of 2,000 stored events: how long its first send (cold) and its next (warm) take. */
async function sendsIn2000(): Promise<{ cold: number; warm: number }> {
  let ms = { cold: Infinity, warm: Infinity }
  await inAgent(async h => {
    const first = turnId(await send(h, 'k1', 'Hello'))
    await settle()
    await h.push(first, ...fullAnswer('Done.', 1))
    await settle()
    const { run_id: run, last_seq: last } = h.sql.exec<{ run_id: string; last_seq: number }>('SELECT run_id, last_seq FROM runs').one()
    let chars = 0
    for (let i = 1; i <= 2000; i++) {
      const text = `Item ${i}: the **quarterly** report at [Acme docs](https://docs.example.com/reports/q${i}?ref=chat&id=${i * 7919}) says revenue grew; see https://news.example.org/a/${i}. `.repeat(4)
      const event = { type: 'part', turnId: first, messageId: `${first}.${i}`, part: { type: 'text', text, linksChecked: true }, model: 'sonnet', at: { iso: '2100-01-01T00:00:00.000Z', ms: 0 } }
      const { drawn, undrawable } = drawEvent([text])
      chars += JSON.stringify(event).length
      h.sql.exec('INSERT INTO events (run_id, seq, turn_id, at_ms, json, drawn, undrawable) VALUES (?, ?, ?, 0, ?, ?, ?)', run, last + i, first, JSON.stringify(event), drawn, undrawable ? 1 : 0)
    }
    h.sql.exec('UPDATE runs SET last_seq = ? WHERE run_id = ?', last + 2000, run)
    expect(chars).toBeGreaterThan(1_500_000)
    // The clock here moves only across I/O, so each send is timed between two turns of the event loop.
    const timed = async (key: string, text: string) => {
      await settle()
      const t0 = performance.now()
      const id = turnId(await send(h, key, text))
      await settle()
      return { ms: performance.now() - t0, typed: h.turn(id).web_fetch_typed_json }
    }
    // The object holds nothing in memory about these events: this is the cold send. The second is the warm one.
    const cold = await timed('k2', `Read ${B} and https://docs.example.com/reports/q1999?ref=chat&id=15830081`)
    const warm = await timed('k3', `Read ${A}`)
    expect(JSON.parse(cold.typed!)).toEqual([B])
    expect(JSON.parse(warm.typed!)).toEqual([A])
    ms = { cold: cold.ms, warm: warm.ms }
  })
  return ms
}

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
