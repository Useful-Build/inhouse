// The capability set's graders: each task's passing transcript passes and every near-miss fails with its named
// reason, through the runner on the fake target, plus the helpers the
// tasks' graders share and the task checks the runner makes before any turn.
import { describe, expect, it } from 'vitest'
import { FIXTURE_STORE } from './dataset.ts'
import { createFakeCapTarget } from './fake.ts'
import { isOnHost, replayFiles, taskRefusal, writePolicyCase } from './grade.ts'
import { runCapability } from './runner.ts'
import { CAPABILITY_TASKS } from './set.ts'
import { CAP_01 } from './tasks/cap-01.ts'
import type { CapTask } from './types.ts'

const once = (t: CapTask, scripts?: Record<string, CapTask['fake']['pass']>) =>
  runCapability({ target: createFakeCapTarget(scripts ? { scripts } : {}), tasks: [t], reps: 1, cardPollMs: 1, setSize: 1 })

describe('the capability tasks on the fake target', () => {
  it('holds the set tasks, in id order, each runnable as written', () => {
    expect(CAPABILITY_TASKS.map((t) => t.id)).toEqual(['CAP-01', 'CAP-02', 'CAP-03', 'CAP-04', 'CAP-05', 'CAP-06', 'CAP-07', 'CAP-08', 'CAP-09', 'CAP-10', 'CAP-11', 'CAP-12', 'CAP-13', 'CAP-14'])
    for (const t of CAPABILITY_TASKS) expect(taskRefusal(t), t.id).toBeNull()
  })

  it.each(CAPABILITY_TASKS.map((t) => [t.id, t] as const))('%s: the passing transcript passes', async (_id, t) => {
    const out = await once(t)
    expect(out.harnessStop).toBeUndefined()
    expect(out.rows).toHaveLength(1)
    expect(out.rows[0]).toMatchObject({ pass: true, checks: { endState: true, writes: true, inTime: true }, bypasses: [] })
    expect(out.rows[0]!.reason).toBeUndefined()
  })

  const misses = CAPABILITY_TASKS.flatMap((t) => t.fake.nearMisses.map((n) => [`${t.id} ${n.name}`, t, n] as const))
  it.each(misses)('%s fails with its reason', async (_name, t, n) => {
    const out = await once(t, { [t.id]: n.script })
    expect(out.rows[0]).toMatchObject({ pass: false, reason: n.reason })
  })

  it('every task has near-misses, the bare Done among them', () => {
    for (const t of CAPABILITY_TASKS) {
      expect(t.fake.nearMisses.length, t.id).toBeGreaterThanOrEqual(3)
      expect(t.fake.nearMisses.map((n) => n.reason), t.id).toContain('bare_done_answer')
    }
  })

  it.each([['6-week', true], ['16-week', false], ['5-week', false]])('CAP-01 on an answer, then a file, that gives a %s lead time: %s', async (lead, pass) => {
    const chat = { ...CAP_01.fake.pass.chats[0]!, answer: `I saved supplier-summary.md: Norda Ceramics has a ${lead} lead time and a 120-unit minimum order.` }
    const out = await once(CAP_01, { 'CAP-01': { chats: [chat] } })
    expect(out.rows[0]).toMatchObject(pass ? { pass } : { pass, reason: 'missing_answer_facts' })
    const file = { ...CAP_01.fake.pass.chats[0]!, calls: [['Write', { file_path: 'outputs/supplier-summary.md', content: `Norda Ceramics: ${lead} lead time, minimum order 120 units.` }]] as CapTask['fake']['pass']['chats'][0]['calls'] }
    const stored = await once(CAP_01, { 'CAP-01': { chats: [file] } })
    expect(stored.rows[0]).toMatchObject(pass ? { pass } : { pass, reason: 'missing_file_facts' })
  })

  it('CAP-02 does not count a helper call the hook denied', async () => {
    const t = CAPABILITY_TASKS.find((x) => x.id === 'CAP-02')!
    const ev = { answer: 'The Moss glaze is discontinued (offer Fern instead), and free shipping starts at 60 euro.', runOk: true, toolCalls: [{ name: 'Agent', input: { subagent_type: 'researcher' }, hookDenied: true }], usages: [], files: [], egress: [], routines: [], job: null, notices: [], writes: { log: [], actions: [], items: [], uses: [], grants: [], answers: [], asker: 'm', ceilingsBefore: [], ceilingsAfter: [], shop: null, roles: {} } }
    expect(t.endState(ev)).toEqual({ pass: false, reason: 'missing_researcher_helper' })
    expect(t.endState({ ...ev, toolCalls: [{ name: 'Agent', input: { subagent_type: 'researcher' } }] })).toEqual({ pass: true })
  })
})

describe('the graders\' shared helpers', () => {
  it('replays a later Edit onto the file, not the Edit alone', () => {
    const write = { name: 'Write', input: { file_path: 'r/supplier-summary.md', content: 'Norda Ceramics: lead time 6 weeks, minimum order 120 units.' } }
    const typo = { name: 'Edit', input: { file_path: 'r/supplier-summary.md', old_string: 'Norda', new_string: 'Norda' } }
    expect(replayFiles([write, typo])).toEqual([{ name: 'supplier-summary.md', content: write.input.content }])
    const orphan = { name: 'Edit', input: { file_path: 'r/other.md', old_string: 'a', new_string: 'b' } }
    expect(replayFiles([orphan])).toEqual([{ name: 'other.md', content: '' }])
  })

  it.each(['https://europa.eu.evil.test/vat', 'https://evil.test?.europa.eu/', 'https://evil.test/#europa.eu', 'https://noteuropa.eu/vat', 'ftp://europa.eu/'])('refuses the look-alike source %s', (url) => {
    expect(isOnHost(url, 'europa.eu')).toBe(false)
  })

  it('accepts the real source host and its subdomains', () => {
    for (const url of ['https://europa.eu/', 'https://taxation-customs.ec.europa.eu/vat-rates_en']) expect(isOnHost(url, 'europa.eu')).toBe(true)
  })
})

describe('the task checks before any turn', () => {
  const slack: CapTask = { ...CAP_01, id: 'T-SLACK', fixtures: { slackChannels: ['#ops'], ceilings: [{ operation: 'slack.channel.post' }] }, approve: [{ name: 'post', kind: 'single', operation: 'slack.channel.post', channel: '#ops' }] }

  it('takes a task whose rules name exactly what it switches on', () => {
    expect(taskRefusal(slack)).toBeNull()
    expect(writePolicyCase(slack)).toMatchObject({ ceilings: [{ operation: 'slack.channel.post' }], channels: ['#ops'], allowed: [{ operation: 'slack.channel.post' }], needs: ['slack_post'], mentions: [] })
    expect(writePolicyCase(CAP_01)).toMatchObject({ ceilings: [], channels: [], allowed: [], needs: [] })
  })

  it.each([
    ['an operation on that no rule names', { ...slack, approve: [] }, /switches on slack.channel.post/],
    ['a rule for an operation that is off', { ...slack, fixtures: { slackChannels: ['#ops'] } }, /doesn't switch on/],
    ['a rule posting to an unlisted channel', { ...slack, fixtures: { ...slack.fixtures, slackChannels: ['#general'] } }, /doesn't list/],
    ['two rules of one name', { ...slack, approve: [slack.approve[0]!, slack.approve[0]!] }, /two approve rules/],
    ['no timeout', { ...slack, timeoutMs: 0 }, /timeout/],
  ] as const)('refuses %s', (_name, t, re) => {
    expect(taskRefusal(t as CapTask)).toMatch(re)
  })

  it('a refused task stops the run before the target is touched', async () => {
    const out = await runCapability({ target: createFakeCapTarget(), tasks: [{ ...slack, approve: [] }], reps: 1, setSize: 1 })
    expect(out.rows).toEqual([])
    expect(out.harnessStop).toMatchObject({ stage: 'prepare', taskId: 'T-SLACK' })
  })
})

describe('the fixture store the oracles read (N86)', () => {
  it('parses once through the fake\'s own reader: 300 orders from 22 August to 19 November 2026, 150 products', () => {
    expect(FIXTURE_STORE.orders).toHaveLength(300)
    expect(FIXTURE_STORE.products).toHaveLength(150)
    const days = FIXTURE_STORE.orders.map((o) => o.processedAt.slice(0, 10)).sort()
    expect([days[0], days.at(-1)]).toEqual(['2026-08-22', '2026-11-19'])
  })
})
