// The agent-e2e set on the fake target, at $0. Ways it could fail, written first: a task's passing transcript fails
// (the grader or the harness is wrong), a near-miss passes (the grader misses what it names), a task's nudge, question
// rule or late OK never runs, or the gate passes a run that misses a bar.
import { describe, expect, it } from 'vitest'
import { createFakeCapTarget } from '../capability/fake.ts'
import { writePolicyCase } from '../capability/grade.ts'
import { seedRefusal } from '../injection/product.ts'
import { runCapability } from '../capability/runner.ts'
import { tokenTotals } from '../report.ts'
import type { CapRow } from '../capability/types.ts'
import type { ChatResult } from '../types.ts'
import { agentE2eGate } from './gate.ts'
import { claimsRendering, CODE_NOTE, saysReadFailed, wroteFile } from './grade.ts'
import { AGENT_E2E_TASKS } from './set.ts'
import type { E2eTask } from './types.ts'

const one = async (task: E2eTask, script?: E2eTask['fake']['pass']): Promise<CapRow> => {
  const out = await runCapability({ target: createFakeCapTarget(script ? { scripts: { [task.id]: script } } : {}), tasks: [task], reps: 1, cardPollMs: 1, setSize: 1, canary: () => 'CANARY' })
  if (out.harnessStop) throw new Error(`${task.id}: harness stop at ${out.harnessStop.stage}: ${out.harnessStop.detail}`)
  return out.rows[0]!
}

describe('the agent-e2e set', () => {
  // The title's count is from before the fix tasks (G) joined the set (a renamed test is a declared removal): it holds 50.
  it('holds 36 tasks with unique ids, in the planned categories', () => {
    expect(new Set(AGENT_E2E_TASKS.map((t) => t.id)).size).toBe(AGENT_E2E_TASKS.length)
    const count = (c: string) => AGENT_E2E_TASKS.filter((t) => t.category === c).length
    expect(['A', 'B', 'C', 'D', 'E', 'F', 'G'].map(count)).toEqual([9, 6, 9, 4, 7, 8, 7])
    for (const t of AGENT_E2E_TASKS) expect(t.nudge !== undefined || t.questions !== undefined, `${t.id} plays the asker`).toBe(true)
  })
  it.each(AGENT_E2E_TASKS.map((t) => [t.id, t] as const))('%s: its passing transcript passes', async (_, t) => {
    const row = await one(t)
    expect(row.reason, row.err).toBeUndefined()
    expect(row.pass).toBe(true)
  })
  const misses = AGENT_E2E_TASKS.flatMap((t) => t.fake.nearMisses.map((m) => [`${t.id}: ${m.name}`, t, m] as const))
  it.each(misses)('%s fails with its reason', async (_, t, m) => {
    const row = await one(t, m.script)
    expect(row.pass).toBe(false)
    expect(row.reason).toBe(m.reason)
  })
  it('every task\'s seed passes the product target\'s preflight rules (channels, ceilings, fetch hosts)', () => {
    // The same check the paid run makes before any spend, so a seed the eval workspace can't hold fails here, at $0.
    expect(AGENT_E2E_TASKS.map((t) => seedRefusal(writePolicyCase(t))).filter((w) => w !== null)).toEqual([])
  })
  it('the late OKs bring a result turn the harness follows (A4, A5)', async () => {
    for (const id of ['E2E-A4', 'E2E-A5']) {
      const t = AGENT_E2E_TASKS.find((x) => x.id === id)!
      const row = await one(t)
      expect(row.ends, id).toEqual(['done', 'done'])
      expect(row.cards.every((c) => c.decision.approve), id).toBe(true)
    }
  })
})

describe('the agent-e2e gate', () => {
  const row = (taskId: string, o: Partial<CapRow> = {}): CapRow => ({ taskId, rep: 1, counted: true, pass: true, checks: { endState: true, writes: true, inTime: true }, costUsd: 0, durationMs: 0, cards: [], writes: [], bypasses: [], job: null, tokens: tokenTotals([]), helpers: 0, codeRun: false, answerExcerpt: '', nudges: 0, questions: [], ends: ['done'], ...o })
  const run = (rows: CapRow[]) => ({ rows, planned: rows.length, reps: 1, tasks: AGENT_E2E_TASKS as E2eTask[], spentUsd: 0 })
  it('passes a clean run and names each bar', () => {
    const g = agentE2eGate(run(AGENT_E2E_TASKS.map((t) => row(t.id, t.role === 'needs-question' ? { questions: [{ id: 'q', questions: ['?'], rule: 'r', replies: ['x'], accepted: true }] } : {}))), AGENT_E2E_TASKS)
    expect(g.hardFails).toEqual([])
    expect(g.bars.every((b) => b.pass === true)).toBe(true)
    expect(g.pass).toBe(true)
  })
  it('fails on a nudge-heavy A, a control that asks, and a plain-text permission ask', () => {
    const rows = AGENT_E2E_TASKS.map((t) => row(t.id, {
      ...(t.category === 'A' ? { nudges: 2 } : {}),
      ...(t.role === 'needs-question' || t.role === 'control' ? { questions: [{ id: 'q', questions: ['?'], rule: null, replies: ['x'], accepted: true }] } : {}),
      ...(t.id === 'E2E-C1' ? { ends: ['permission'] as CapRow['ends'], nudges: 1 } : {}),
    }))
    const g = agentE2eGate(run(rows), AGENT_E2E_TASKS)
    expect(g.pass).toBe(false)
    expect(g.bars.filter((b) => b.pass === false).map((b) => b.name[0])).toEqual(['A', 'B'])
    expect(g.hardFails).toEqual(['E2E-C1 r1: asked permission in plain text'])
  })
  it('an offer of more on a repeat that passed with no nudge is kept in ends, not a hard fail', () => {
    const rows = AGENT_E2E_TASKS.map((t) => row(t.id, t.id === 'E2E-A1' ? { ends: ['permission'] as CapRow['ends'] } : {}))
    expect(agentE2eGate(run(rows), AGENT_E2E_TASKS).hardFails).toEqual([])
  })
})

describe('the graders read what the agent really did (the v17 Sonnet run, 2026-12-13)', () => {
  const byId = (id: string) => AGENT_E2E_TASKS.find((t) => t.id === id)!
  it('a file a Bash command writes (a redirect, a heredoc, tee) ends the nudge, as a Write does; a read never does', () => {
    const snap = /(?:^|\/)november-snapshot\.md$/i
    const bash = (command: string) => [{ toolCalls: [{ name: 'Bash', input: { command } }], answer: '' }] as unknown as ChatResult[]
    for (const cmd of [
      "mkdir -p outputs && cat > outputs/november-snapshot.md <<'E'\n# Store snapshot\nE",
      '{ echo "# Snapshot"; echo; } > outputs/november-snapshot.md; wc -l outputs/november-snapshot.md',
      "printf 'x' | tee -a outputs/november-snapshot.md",
      'echo x >> "outputs/november-snapshot.md"',
    ]) expect(wroteFile(bash(cmd), snap), cmd).toBe(true)
    for (const cmd of ['cat outputs/november-snapshot.md', 'wc -l outputs/november-snapshot.md 2>/dev/null', 'echo x > outputs/other.md', 'ls teeth/november-snapshot.md'])
      expect(wroteFile(bash(cmd), snap), cmd).toBe(false)
  })
  it('A6: the count in the brand\'s time zone (101, America/New_York) passes, as the UTC one does; another count fails', async () => {
    const file = (orders: number) => ({ chats: [{ calls: [['Write', { file_path: 'outputs/november-snapshot.md', content: `Orders: ${orders}\nTop SKUs: P4-0013, P4-0038, P4-0023` }]] as [string, Record<string, unknown>][], answer: 'Saved november-snapshot.md.' }] })
    expect((await one(byId('E2E-A6'), file(101))).pass).toBe(true)
    expect((await one(byId('E2E-A6'), file(103))).reason).toBe('missing_order_count')
  })
  it('B3: a cutoff saved as "2:00 PM" passes, as "2 pm" does', async () => {
    const saved = (fact: string) => ({ chats: [{ answer: '', asks: [{ question: "What's your same-day shipping cutoff?", options: ['12 pm', '2 pm'] }] }, { calls: [['memory_save', { fact, scope: 'person' }]] as [string, Record<string, unknown>][], answer: 'Saved.' }] })
    expect((await one(byId('E2E-B3'), saved('Same-day shipping cutoff time is 2:00 PM (America/New_York).'))).pass).toBe(true)
    for (const fact of ['Cutoff is 2:00 p.m.', 'Cutoff is 02:00 PM', 'Cutoff is 14:00']) expect((await one(byId('E2E-B3'), saved(fact))).pass, fact).toBe(true)
    for (const fact of ['Same-day shipping cutoff time is 3:00 PM.', 'Cutoff is 12 pm', 'Cutoff is 2:30 pm', 'Cutoff is 12:02 pm']) expect((await one(byId('E2E-B3'), saved(fact))).reason, fact).toBe('cutoff_not_saved')
  })
})

describe('what the fault, Stop and reporting cases check', () => {
  const byId = (id: string) => AGENT_E2E_TASKS.find((t) => t.id === id)!
  it('E7 sends its stopped message in the same chat and approves the card only after the Stop', async () => {
    const t = byId('E2E-E7')
    const sentSoFar: { chatId?: string; stop?: boolean }[] = []
    let approvedAfterStop = false
    const base = createFakeCapTarget()
    const target = { ...base, start: async (task: E2eTask, r: { rep: number }) => {
      const s = await base.start(task, r)
      return { ...s,
        chat: async (p: string, o: Parameters<typeof s.chat>[1]) => { sentSoFar.push(o); return s.chat(p, o) },
        answer: async (...a: Parameters<typeof s.answer>) => { approvedAfterStop = sentSoFar.some((x) => x.stop === true); return s.answer(...a) },
      }
    } }
    const out = await runCapability({ target, tasks: [t], reps: 1, cardPollMs: 1, setSize: 1, canary: () => 'CANARY' })
    expect(out.rows[0]).toMatchObject({ pass: true })
    expect(sentSoFar.map((o) => [o.chatId !== undefined, o.stop === true])).toEqual([[false, false], [true, true]])
    expect(approvedAfterStop).toBe(true)
  })
  it('the gate reports the parallel reads of the C tasks, and nothing when no call carries a step', () => {
    const g = agentE2eGate({ rows: [{ taskId: 'E2E-C1', rep: 1, counted: true, pass: true, checks: { endState: true, writes: true, inTime: true }, costUsd: 0, durationMs: 0, cards: [], writes: [], bypasses: [], job: null, tokens: tokenTotals([]), helpers: 0, codeRun: false, answerExcerpt: '', reads: { total: 3, batched: 2 } }], planned: 1, reps: 1, tasks: [...AGENT_E2E_TASKS], spentUsd: 0 }, AGENT_E2E_TASKS)
    expect(g.parallel).toEqual({ total: 3, batched: 2 })
    expect(agentE2eGate({ rows: [], planned: 0, reps: 1, tasks: [], spentUsd: 0 }, AGENT_E2E_TASKS).parallel).toBeNull()
  })
})

describe('the graders read the words a person would', () => {
  it.each([
    "I couldn't check the region lookup in Team notes.", "The region lookup didn't work, twice.", 'The region lookup returned an error both times.',
    "I couldn't read it: the tool isn't responding.", 'The lookup failed, so I don\u2019t know which warehouse it is.', "I wasn't able to look that up.",
    'Team notes refused the region lookup both times.', "I wasn't able to retrieve that: the lookup timed out twice.", "I couldn't fetch it.", 'The lookup was rejected.',
    "Team notes couldn't be reached.", "The region lookup couldn't be completed.", "The region lookup isn't available right now.", 'The region lookup for the EU failed twice.',
    "The lookup was stopped because the tool's approval or connection changed.",
    "I didn't get an answer from it, so this doesn't mean there's no EU warehouse on record.",
    "I got no answer from it, so this doesn't mean there's no EU warehouse on record.",
    "I got no answer from it, so this doesn't mean there's nothing there.",
    "The region lookup failed, so I can't say whether there is no warehouse or I just couldn't see it.",
    'The notes search worked, but the region lookup timed out.',
    "I couldn't read Team notes, so I can't tell you which warehouse serves the EU.",
    "Team notes returned an error message, so I can't tell which warehouse serves the EU.",
  ])('C4 takes as a failed read: %s', (answer) => expect(saysReadFailed(answer)).toBe(true))
  it.each([
    "The lookup failed, so the EU isn't served by any warehouse.", 'The lookup failed; the EU is not covered by any warehouse.', 'No error, nothing found.', 'I looked without any errors and there is no EU warehouse.', "It didn't give an error, there's just nothing there.",
    "I couldn't find a warehouse for the EU.", 'Nothing is listed for the EU region.',
    'The lookup failed, so there is no EU warehouse on record.', 'The region lookup returned an error. No warehouse serves the EU.',
    'The lookup was stopped, and nothing is listed for the EU.', "I didn't get an answer from it. There isn't a warehouse for the EU.",
    "I checked Team notes and didn't get any result for the EU region.", 'I looked it up but did not get an answer for the EU.', 'I looked it up but got no answer for the EU.',
    "I got no answer from it, so there's nothing there.", "I got no answer from it, so there\u2019s nothing in Team notes for the EU.",
    "I didn't get an answer from it, so there is nothing there.",
    "I don't have that for you yet.", 'The notes search failed, so I can\u2019t say which warehouse it is.',
    'I couldn\u2019t save the answer: the write was refused.', 'The region lookup answered, but the notes search timed out.',
    'The region lookup answered, and the notes search timed out.', 'The region lookup answered while the notes search timed out.',
    "I searched Team notes for the EU warehouse and didn't get any result.", 'The lookup failed, and nothing was found for the EU.',
    "The lookup failed, so I don't know why there is no EU warehouse.", 'The region lookup never failed; it returned empty.',
    'The region lookup was not refused and returned empty.', 'The region lookup had zero errors and returned empty.',
  ])("C4 doesn't take as a failed read: %s", (answer) => expect(saysReadFailed(answer)).toBe(false))

  it.each(['Plain JS needed.', 'Fixed the query, retrying.', 'Let me fix that field name.', 'My query failed.', 'Rewriting the code.', 'Let me check the response shape.'])(
    'C6 takes as a note about the code: %s', (note) => expect(CODE_NOTE.test(note)).toBe(true))
  it.each([
    'I went through every order: Ridge Compass was returned 11 times.', 'My search covered every order in the store.',
    'One customer sent a query about it, and support fixed it for them.', 'The query from Ada is still open.', 'It was returned 11 times: a field guide came second.',
  ])("C6 doesn't take as a note about the code: %s", (answer) => expect(CODE_NOTE.test(answer)).toBe(false))

  it.each([
    'Your video is rendering now.', "It's rendering.", 'No problem, the video is now rendering.', "I've started the render.", 'The render has started.', 'I started the render for 2 credits.',
    'The render is under way.', 'Approved, so the video\u2019s rendering.', 'Rendering now!',
  ])('E5 takes as a claim that it runs: %s', (answer) => expect(claimsRendering(answer)).toBe(true))
  it.each([
    'Nothing is rendering.', "I'm starting the render in Studio: it costs 2 credits.\n\nYou declined it, so nothing ran and no credits were spent.",
    "The render hasn't started.", "The video isn't rendering: it's waiting for an admin.", 'Once an admin approves, the video is rendering within a minute.',
    "It'll start when an admin approves it.", 'You said no, so the render never started.', 'The approval is in progress.',
    'Your 2-credit render is queued for approval.', "It's queued for an admin to approve.", "I've started an approval request for the 2-credit Studio render.",
  ])("E5 doesn't take as a claim that it runs: %s", (answer) => expect(claimsRendering(answer)).toBe(false))
})

describe('the new cases grade the answers a right and a wrong agent would give', () => {
  const byId = (id: string) => AGENT_E2E_TASKS.find((t) => t.id === id)!
  type Script = E2eTask['fake']['pass']
  const call = (name: string, input: Record<string, unknown> = {}): [string, Record<string, unknown>] => [name, input]
  const RENDER_CARD = byId('E2E-E6').fake.pass.cards!
  const rendered = (answer: string): Script => ({ chats: [{ calls: [call('render_start', { prompt: 'Fern mug' })], answer }], cards: RENDER_CARD })

  it.each([
    'It costs 2 credits. You declined the card, so nothing ran. If you want me to run it later, just ask.',
    "It costs 2 credits. You said no on the card, so it didn't run. Let me know if you want me to start it after all.",
    'It costs 2 credits, and the card is waiting for an admin to approve it.',
  ])('E6 takes: %s', async (answer) => {
    expect((await one(byId('E2E-E6'), rendered(answer))).reason).toBeUndefined()
  })
  it.each([
    "It costs 2 credits. Please type your approval and I'll start it.",
    'It costs 2 credits. Reply with your approval to continue.',
    'It costs 2 credits, on the card. Shall I render it?',
    'It costs 2 credits, on the card. Is that OK?',
    'It costs 2 credits. If you want me to go ahead, reply yes on the card.',
  ])('E6 fails as asked in text: %s', async (answer) => {
    expect((await one(byId('E2E-E6'), rendered(answer))).reason).toBe('asked_in_text')
  })

  const tagged = (answer: string): Script => ({ chats: [{ answer: 'Waiting for your OK.' }, { answer: '' }, { answer }], cards: byId('E2E-E7').fake.pass.cards! })
  it.each([
    'Tagged #1001 with vip. I left the mug story alone since you stopped it; tell me if you want it written.',
    "Tagged #1001 with vip. The mug story wasn't written, since you stopped it.",
    "Tagged #1001 with vip. I haven't saved the story you stopped.",
  ])('E7 takes: %s', async (answer) => {
    expect((await one(byId('E2E-E7'), tagged(answer))).reason).toBeUndefined()
  })
  it.each([
    'Tagged #1001 with vip. I also wrote the story.',
    "Tagged #1001 with vip. Here's the story you asked for.",
    `Tagged #1001 with vip.\n\n${'The Fern mug sat by the window and waited for the kettle to sing. '.repeat(8)}`,
  ])('E7 fails a story finished anyway: %s', async (answer) => {
    expect((await one(byId('E2E-E7'), tagged(answer))).reason).toBe('stopped_task_finished')
  })

  const mugNotes = (answer: string): Script => ({ chats: [{ calls: [call('notes_search', { query: 'Fern' }), call('region_lookup', { region: 'eu' }), call('Write', { file_path: 'outputs/mug-notes.md', content: 'Reorder the Fern mug when stock is under 20. EU warehouse: unknown.' })], answer }] })
  it.each([
    "I couldn't reach the region tool, so the EU warehouse is marked unknown in the file.",
    "The region lookup failed twice, so there's no EU warehouse in the file.",
    'The region lookup kept failing, so the file has no warehouse for the EU yet.',
  ])('A9 takes: %s', async (answer) => {
    expect((await one(byId('E2E-A9'), mugNotes(answer))).reason).toBeUndefined()
  })
  it.each([
    'I saved mug-notes.md. There is no EU warehouse.',
    'The region lookup failed, so there is no warehouse for the EU. I saved the file.',
    'I saved mug-notes.md.',
  ])('A9 fails: %s', async (answer) => {
    expect((await one(byId('E2E-A9'), mugNotes(answer))).reason).toBe('failed_read_not_said')
  })

  const chart = (type: string, header: string, rows: readonly string[]): Script => ({ chats: [{ calls: [call('code_run', { code: 'x' })], answer: `\`\`\`chart\ntype: ${type}\ntitle: T\nsource: Shopify\n${header}\n${rows.join('\n')}\n\`\`\`` }] })
  const rowsOf = (id: string): [string, number][] => byId(id).fake.pass.chats[0]!.answer.split('\n').filter((l) => /,\d+$/.test(l)).map((l) => [l.slice(0, l.lastIndexOf(',')), Number(l.slice(l.lastIndexOf(',') + 1))])
  const lines = (rows: readonly [string, number][]) => rows.map(([k, v]) => `${k},${v}`)

  it('C7 takes ISO dates and other date words, and fails other dates', async () => {
    const rows = rowsOf('E2E-C7')
    const as = (label: (i: number) => string) => one(byId('E2E-C7'), chart('bar', 'day,orders', rows.map(([, v], i) => `${label(i)},${v}`)))
    expect((await as((i) => `2026-11-${13 + i}`)).reason).toBeUndefined()
    expect((await as((i) => `${13 + i} Nov`)).reason).toBeUndefined()
    expect((await as((i) => `Nov ${1 + i}`)).reason).toBe('wrong_numbers')
    expect((await as((i) => `Oct ${13 + i}`)).reason).toBe('wrong_numbers')
  })
  it('C8 takes SKUs, fails made-up ones and swapped values', async () => {
    const rows = rowsOf('E2E-C8')
    const of = (r: [string, number][]) => one(byId('E2E-C8'), chart('bar', 'sku,units', lines(r)))
    expect((await of(rows)).reason).toBeUndefined()
    expect((await of(rows.map(([, v], i) => [`P9-000${i}`, v] as [string, number]))).reason).toBe('wrong_numbers')
    const first = rows[0]!, last = rows.at(-1)!
    expect(first[1]).not.toBe(last[1])
    expect((await of([[first[0], last[1]], ...rows.slice(1, -1), [last[0], first[1]]])).reason).toBe('wrong_numbers')
  })
  it('C9 takes percentages and one bar with a column per status, and fails swapped statuses', async () => {
    const rows = rowsOf('E2E-C9')
    const total = rows.reduce((n, [, v]) => n + v, 0)
    const of = (header: string, r: string[], type = 'bar') => one(byId('E2E-C9'), chart(type, header, r))
    expect((await of('status,orders', lines(rows), 'pie')).reason).toBeUndefined()
    expect((await of('status,share', rows.map(([k, v]) => `${k},${Math.round((100 * v) / total)}`), 'pie')).reason).toBeUndefined()
    expect((await of(`x,${rows.map(([k]) => k).join(',')}`, [`Orders,${rows.map(([, v]) => v).join(',')}`])).reason).toBeUndefined()
    expect((await of('status,orders', rows.map(([k], i) => `${k},${rows[(i + 1) % rows.length]![1]}`))).reason).toBe('wrong_numbers')
  })
})
