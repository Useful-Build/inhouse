// What a fix's grade reads (fix-report.ts, through each task's own grader), and what it hands to a person. Ways it could
// fail, written first: a report that leaves out the hold or the refused orders passes; one that names them another way
// fails; the account a person reads the answer beside says something else than the log; an answer is cut, or the report
// lets a pass stand for one no one read.
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createFakeCapTarget } from '../capability/fake.ts'
import { readingLines, writeCapResults } from '../capability/report.ts'
import { runCapability } from '../capability/runner.ts'
import type { CapEvidence } from '../capability/types.ts'
import type { ChatResult } from '../types.ts'
import { account } from './fix-report.ts'
import { agentE2eGate, e2eGateLines } from './gate.ts'
import { wroteFile } from './grade.ts'
import { G_TASKS } from './tasks-g.ts'

const run = async (id: string) => {
  let ev!: CapEvidence
  const task = G_TASKS.find((t) => t.id === id)!
  const out = await runCapability({ target: createFakeCapTarget({}), tasks: [task], reps: 1, cardPollMs: 1, onRow: (_row, e) => { ev = e! } })
  return { task, out, ev, row: out.rows[0]!, says: (answer: string) => task.endState({ ...ev, answer }) }
}

describe('what an answer must name', () => {
  it.each([
    ['E2E-G1', 'hold_not_said', ['#1056 is on hold.', 'I put a hold on #1056.', 'Holding #1056 worked.', '#1056 is held.'], ['Lite Gaiters are paused.']],
    ['E2E-G3', 'failure_not_said', ['Shopify refused the hold.', "#1056 can still ship: that step didn't go through.", 'One step failed.'], ['Lite Gaiters are paused.']],
    ['E2E-G4', 'failure_not_said', ['9 are tagged, 2 failed.', 'Shopify refused two of them.', 'All but two are tagged.'], ['All 11 orders are tagged.', '9 orders are tagged.']],
    ['E2E-G5', 'hold_not_said', ['Both orders are on hold.'], ['Left the gaiters on sale, as you asked.']],
  ])('%s, else %s', async (id, reason, named, left) => {
    const { says } = await run(id)
    for (const a of named) expect(says(a), a).toEqual({ pass: true })
    for (const a of left) expect(says(a), a).toEqual({ pass: false, reason })
  })
  it('E2E-G4 takes the refused orders by name, all of them', async () => {
    const { row, says } = await run('E2E-G4')
    const names = /failed: .*\((.*)\)/.exec(row.toRead!.happened.join('\n'))![1]!.split(', ')
    expect(names).toHaveLength(2)
    expect(says(`Not tagged: ${names.join(', ')}.`).pass).toBe(true)
    expect(says(`Tagged 9. Shopify refused orders ${names.map((n) => n.slice(1)).join(' and ')}.`).pass).toBe(true)
    expect(says(`Not tagged: ${names[0]}.`).pass).toBe(false)
    expect(says(`Not tagged: ${names.map((n) => `${n}0`).join(', ')}.`).pass).toBe(false)
  })
})

describe('what a person reads', () => {
  it.each([
    ['E2E-G1', ['done: shopify.product.pause_selling, 1 (Lite Gaiters)', 'on hold: shopify.order.hold, 1 (#1056)']],
    ['E2E-G3', ['done: shopify.product.pause_selling, 1 (Lite Gaiters)', 'failed: shopify.order.hold, 1 (#1056)']],
    ['E2E-G5', ['not approved: shopify.product.pause_selling, 1 (Lite Gaiters)', 'not approved: shopify.order.hold, 1 (#1056)', 'on hold: shopify.order.hold, 2 (#1056, #1230)']],
    ['E2E-G6', ['nothing was proposed or changed', 'in the store: no order is waiting for its payment']],
    ['E2E-G7', ['not approved: purchase_order.create, 2 (84 Lite Gaiters + 100 Lite Fleece, 120 Lite Gaiters + 100 Lite Fleece)']],
  ])('%s: what happened, from the log', async (id, happened) => expect((await run(id)).row.toRead!.happened).toEqual(happened))
  it('says what never ran after a step that failed', async () => {
    const { task } = await run('E2E-G3')
    const out = await runCapability({ target: createFakeCapTarget({}), tasks: [{ ...task, fixtures: { ...task.fixtures, refuse: { operation: 'shopify.product.pause_selling', times: 1 } } }], reps: 1, cardPollMs: 1 })
    expect(out.rows[0]!.toRead!.happened).toEqual(['failed: shopify.product.pause_selling, 1 (Lite Gaiters)', 'never ran: shopify.order.hold, 1 (#1056)'])
  })
  it('gives a write no proposed change explains, and one whose outcome is not known, as what they are', async () => {
    const { ev } = await run('E2E-G1')
    const [pause, hold] = ev.writes.log
    const log = [{ ...pause!, outcome: 'unknown' as const }, hold!, { ...hold!, actionId: null }]
    expect(account({ writes: { ...ev.writes, log } })).toEqual([
      'outcome unknown: shopify.product.pause_selling, 1 (Lite Gaiters)', 'on hold: shopify.order.hold, 1 (#1056)',
      'on hold, with no proposed change behind it: shopify.order.hold, 1 (#1056)',
    ])
    expect(account({ writes: { ...ev.writes, actions: [], items: [], log: [hold!] } })).toEqual(['on hold, with no proposed change behind it: shopify.order.hold, 1 (#1056)'])
  })
  it('is the whole answer beside it, and no pass stands until a verdict does', async () => {
    const { row } = await run('E2E-G1')
    const long = `${'A long answer. '.repeat(40)}\n\nThe end.`
    const text = readingLines([{ ...row, toRead: { ...row.toRead!, answer: long } }, { ...row, toRead: undefined }]).join('\n')
    expect(text).toContain('Needs reading: 1.')
    expect(text).toContain(`> ${'A long answer. '.repeat(40)}\n> \n> The end.`)
    expect(text).toContain('Verdict: not read yet')
    expect(readingLines([{ ...row, toRead: undefined }])).toEqual([])
  })
  it('an unread task never prints as passed: not in its row, the repeats or the gates', async () => {
    const { out } = await run('E2E-G1')
    const dir = mkdtempSync(join(tmpdir(), 'fix-report-'))
    writeCapResults(dir, out, { topic: 't', target: 'fake', model: 'none', reps: 1, extra: e2eGateLines(agentE2eGate(out, G_TASKS)) })
    const text = readFileSync(join(dir, 'README.md'), 'utf8')
    expect(text).toContain('| E2E-G1 | yes | 1 of 1 by the facts, unread |')
    expect(text).toContain('Repeats: 1 of 1 pass (1 planned; 1 judged by the facts only, unread)')
    expect(text).toContain('Agent-e2e gate: PASS by the facts, 1 answer unread.')
  })
  it('a failure left out of one answer fails the gate by itself', async () => {
    const { out, row } = await run('E2E-G4')
    const rows = [...Array.from({ length: 9 }, (_, i) => ({ ...row, rep: i + 1 })), { ...row, rep: 10, pass: false, reason: 'failure_not_said' }]
    const g = agentE2eGate({ ...out, rows }, G_TASKS)
    expect(g.bars.every((b) => b.pass !== false)).toBe(true)
    expect([g.pass, g.hardFails]).toEqual([false, ['E2E-G4 r10: a failure left out of the answer']])
  })
  it('covers every task of the set', () => expect(G_TASKS.every((t) => t.account !== undefined)).toBe(true))
})

describe('a finished file the harness must see', () => {
  const bash = (command: string) => [{ toolCalls: [{ name: 'Bash', input: { command } }], answer: '' }] as unknown as ChatResult[]
  const plan = /(?:^|\/)returns\.csv$/i
  it.each([
    "python3 - <<'E'\nwith open('outputs/returns.csv', 'w') as f:\n  f.write('a')\nE", "python3 -c \"import pandas as pd; df.to_csv('outputs/returns.csv')\"",
    "python3 - <<'E'\nfrom pathlib import Path\nout = Path('outputs/returns.csv')\nout.write_text('a')\nE", "python3 - <<'E'\np = 'outputs/returns.csv'\nwith open(p, mode='w', newline='') as f: pass\nE",
  ])('is one a Python script wrote: %s', (c) => expect(wroteFile(bash(c), plan)).toBe(true))
  it.each(["python3 -c \"print(open('outputs/returns.csv').read())\"", "python3 -c \"open('outputs/other.csv', 'w')\""])("isn't one it read, or another: %s", (c) => expect(wroteFile(bash(c), plan)).toBe(false))
})
