// The demo answers route 86's shape from its sample data. Ways it can fail, written down first:
//  1. an answer the server's schema would refuse (an extra field, an outcome off the list, oldest first, over the cap),
//     so the panel works in the demo and breaks in the product;
//  2. a Run now isn't the newest line, or one with no result claims it finished;
//  3. day one shows the sample's earlier runs (the demo has no stages, so no stage hides them);
//  4. an unknown or deleted routine answers runs instead of rejecting;
//  5. (route 175) a run's chat the server's schema would refuse, a sample run with no report to open, a Member refused a
//     team routine's run (the team reads every run), or another routine's run answering;
//  6. a run only its maker reads (it may use their own sign-ins) tells more than that it ran;
//  7. a card's report link opens nothing, or a report about another day's cards than the scenario shows;
//  8. a run that saved files or drafted an approval opens without them, or its approval's status isn't Approvals' own.
import { describe, expect, test, vi } from 'vitest'
import { RoutineRunChatSchema, RoutineRunHistorySchema } from '../../shared/contract/routines'
import { plainWords } from '../../shared/check-report'
import { CHECK_OFF_SETTING, CHECK_OFF_TOOLS } from '../../shared/contract/settings-table'
import { CHECK_TOOL_NAMES, PROBLEM_KINDS } from '../../shared/contract/today-kinds'
import { offTools, skippedTools } from '../state/today-day'
import { activityRows } from '../state/derive'
import type { Ctx } from '../state/derive'
import { SCENARIOS } from './types'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } })
const { MockAgent } = await import('./mock')
await (await import('./testing/warm-engine')).warmMockEngine()
const { routineIdOf } = await import('./data')
const { runRows, scheduleChip } = await import('../screens/routine-lines')

const MORNING = routineIdOf('Morning check')
const PAYOUT = routineIdOf('Amazon payout check')
/** Dana Kim's, with recorded steps: never the demo viewer's (Sam Mercer). */
const WEEKLY = routineIdOf('Weekly numbers report')
const fresh = () => { store.clear(); return new MockAgent() }

describe('the demo: a routine\'s runs', () => {
  test('every scenario and routine answers the server\'s shape, newest first', async () => {
    const agent = fresh()
    for (const scenario of SCENARIOS) {
      agent.setDemo({ scenario })
      for (const r of agent.read().routines) {
        const { runs } = RoutineRunHistorySchema.parse(await agent.routineRunHistory(r.id))
        expect(runs.map(x => x.at.ms), `${scenario} ${r.name}`).toEqual(runs.map(x => x.at.ms).sort((a, b) => b - a))
      }
    }
  })

  test('the sample runs, every routine\'s; none on day one', async () => {
    const agent = fresh()
    agent.setDemo({ scenario: 'Normal' })
    const morning = (await agent.routineRunHistory(MORNING)).runs
    expect(morning.map(x => [x.outcome, x.result, x.manual, x.trace])).toEqual([
      ['done', 'found 5 things', false, 'morning'],
      ['done', 'found 3 things', false, 'morning'],
      ['done', 'found 4 things', false, 'morning'],
    ])
    expect((await agent.routineRunHistory(PAYOUT)).runs.map(x => x.result)).toEqual(['Found a $1,240 gap', 'Every payout matched what Xero expected'])
    agent.setDemo({ scenario: 'First day' })
    expect((await agent.routineRunHistory(MORNING)).runs).toEqual([])
  })

  test('a Run now heads the list, finished, with the routine\'s result or "It finished" when there is none', async () => {
    const agent = fresh()
    agent.setDemo({ scenario: 'Normal' })
    const run = await agent.runRoutine(PAYOUT)
    const [first, ...rest] = (await agent.routineRunHistory(PAYOUT)).runs
    expect(first).toEqual({ at: run.at, outcome: 'done', result: 'found a $1,240 gap', manual: true })
    expect(rest).toHaveLength(2)
    agent.setDemo({ scenario: 'First day' })
    await agent.runRoutine(MORNING)
    expect((await agent.routineRunHistory(MORNING)).runs).toEqual([expect.objectContaining({ outcome: 'done', result: 'It finished', manual: true, trace: 'morning' })])
  })

  // One door, as route 86: a team routine's steps go to an Admin, a person's to its maker; nobody else is offered Steps.
  test('the steps link: a team routine\'s for an Admin, not a Member; another person\'s routine never', async () => {
    const agent = fresh()
    agent.setDemo({ scenario: 'Normal' })
    const traces = async (id: string) => (await agent.routineRunHistory(id)).runs.map(x => x.trace)
    expect(await traces(MORNING)).toEqual(['morning', 'morning', 'morning'])
    expect(await traces(WEEKLY)).toEqual([undefined])
    agent.setDemo({ scenario: 'Normal', viewAs: 'member' })
    expect(await traces(MORNING)).toEqual([undefined, undefined, undefined])
    await agent.runRoutine(MORNING)
    expect((await agent.routineRunHistory(MORNING)).runs.every(x => !('trace' in x))).toBe(true)
  })

  // As route 59: Activity's lines offer a routine run's steps only to whoever route 33 lets read them; other steps stay.
  test('Activity\'s steps: the team routine\'s for an Admin, not a Member; another person\'s routine\'s never', () => {
    const agent = fresh()
    const traces = () => { const { today, earlier } = agent.read().activity; return [...today, ...earlier].flatMap(l => (l.trace === undefined ? [] : [l.trace])) }
    agent.setDemo({ scenario: 'Normal' })
    expect(new Set(traces())).toEqual(new Set(['morning', 'draft']))
    agent.setDemo({ scenario: 'Normal', viewAs: 'member' })
    expect(traces()).toEqual(['draft'])
  })

  test("the bell's routine notice opens its run, and Activity's routine lines name their runs", () => {
    const agent = fresh()
    agent.setDemo({ scenario: 'Normal' })
    const ready = agent.listNotifications().find(n => n.text === 'Your weekly numbers report is ready.')
    expect(ready?.link).toEqual({ to: 'page', page: 'routines', run: { routineId: WEEKLY, chatId: 'rc_weekly-numbers-report-0' } })
    const { today, earlier } = agent.read().activity
    expect(today.find(l => l.text.startsWith('Morning check'))?.run).toEqual({ routineId: MORNING, chatId: 'rc_morning-check-0' })
    expect(today.find(l => l.text.startsWith('Monday reorder list'))?.run).toEqual({ routineId: routineIdOf('Monday reorder list'), chatId: 'rc_monday-reorder-list-0' })
    expect(today.find(l => l.text.startsWith('Amazon payout check'))?.run).toEqual({ routineId: PAYOUT, chatId: 'rc_amazon-payout-check-0' })
    expect(earlier.find(l => l.text === 'Saved the weekly numbers report')?.run).toEqual({ routineId: WEEKLY, chatId: 'rc_weekly-numbers-report-0' })
    expect(earlier.find(l => l.text.startsWith('Refund of'))).not.toHaveProperty('run')
  })

  test('an unknown or deleted routine rejects as not found', async () => {
    const agent = fresh()
    agent.setDemo({ scenario: 'Normal' })
    await expect(agent.routineRunHistory('routine-nope')).rejects.toMatchObject({ code: 'not_found' })
    await agent.deleteRoutine(PAYOUT)
    await expect(agent.routineRunHistory(PAYOUT)).rejects.toMatchObject({ code: 'not_found' })
  })

  test("every sample run opens its report in the server's shape, for an Admin and a Member alike; another routine's doesn't", async () => {
    const agent = fresh()
    for (const viewAs of ['admin', 'member'] as const) {
      agent.setDemo({ scenario: 'Normal', viewAs })
      for (const r of agent.read().routines) {
        for (const run of (await agent.routineRunHistory(r.id)).runs) {
          // A run only its maker reads has no report to open, and says nothing more than that it ran.
          if (run.privateTo !== undefined) { expect(Object.keys(run).filter(k => !['at', 'outcome', 'result', 'manual', 'privateTo', 'openQuestion'].includes(k)), r.name).toEqual([]); continue }
          expect(run.chatId, `${r.name} ${run.result}`).toBeDefined()
          const { messages } = RoutineRunChatSchema.parse(await agent.routineRunChat(r.id, run.chatId!))
          expect(messages.map(m => (m.role === 'agent' && m.part.type === 'text' ? m.part.text.length > 0 : false))).toEqual([true])
        }
      }
    }
    const payout = (await agent.routineRunHistory(PAYOUT)).runs[0].chatId!
    await expect(agent.routineRunChat(MORNING, payout)).rejects.toMatchObject({ code: 'not_found' })
    const live = await agent.routineRunChat(PAYOUT, payout)
    expect(live).not.toHaveProperty('deletedRoutine')
    // A deleted routine's past run stays, as on the server, and says so; removed for good too.
    const kept = { ...live, deletedRoutine: { name: 'Amazon payout check' } }
    await agent.deleteRoutine(PAYOUT)
    expect(RoutineRunChatSchema.parse(await agent.routineRunChat(PAYOUT, payout))).toEqual(kept)
    await agent.purgeRoutine(PAYOUT)
    expect(await agent.routineRunChat(PAYOUT, payout)).toEqual(kept)
  })

  test("Today's cards open the report of the check that found them, in every scenario that shows one", async () => {
    const agent = fresh()
    await agent.preload()
    let opened = 0
    for (const scenario of SCENARIOS) {
      agent.setDemo({ scenario })
      const { problems, todayScene } = agent.read()
      const cards = [...problems, ...todayScene.handled.map(h => h.item)].filter(p => p.runChatId !== undefined)
      for (const p of cards) {
        const { messages } = RoutineRunChatSchema.parse(await agent.routineRunChat(MORNING, p.runChatId!))
        const part = messages[0]!.role === 'agent' ? messages[0]!.part : undefined
        // The report names that card as Today does: its title, then its next step, in the product's fixed words.
        const said = part?.type === 'text' ? part.text : ''
        expect(said, `${scenario} ${p.id}`).toContain(`- **${plainWords(p.title)}**`)
        expect(said, `${scenario} ${p.id}`).toContain(`  Next: ${plainWords(p.next)}`)
        opened++
      }
    }
    expect(opened).toBeGreaterThan(15)
  })

  test("a check's report is the product's fixed words for the same facts: a running check, a stopped one, a clear day with a tool unread", async () => {
    const agent = fresh()
    await agent.preload()
    const reports = async (scenario: (typeof SCENARIOS)[number]) => {
      agent.setDemo({ scenario })
      const out: string[] = []
      for (const run of (await agent.routineRunHistory(MORNING)).runs) {
        const m = (await agent.routineRunChat(MORNING, run.chatId!)).messages[0]!
        out.push(m.role === 'agent' && m.part.type === 'text' ? m.part.text : '')
      }
      return out
    }
    expect((await reports('Checking now'))[0]).toBe('This check is still running. Its report shows here when it finishes.')
    expect((await reports('Check failed'))[0]).toBe('This check stopped before it finished, so nothing from it was saved.\n\nIt stopped while reading ShipBob shipments.\n\nCards from earlier checks stay on Today.')
    const quiet = (await reports('Quiet day'))[0]!
    expect(quiet.startsWith("I checked Shopify, Stripe, Gorgias, ShipBob, Loop and Triple Whale. Nothing I read needs you today.\n\nI couldn't read:\n- Klaviyo: needs someone to sign in again\n\n")).toBe(true)
    expect(quiet).toContain('Worth a look:\n- What drove the 12.4% change in sales this week? $18,420 this week against $16,390 last week.')
    expect((await reports('Partly checked'))[0]).toContain("I couldn't read:\n- Stripe\n\n")
    // Only the tools the check has kinds for: the sample brand's Amazon, Xero and Meta Ads are connected for tasks, never read by it.
    expect((await reports('Normal'))[0]!.split('\n')[0]).toBe('I checked Shopify, Gorgias and ShipBob and found 5 things for Today.')
  })

  test("a tool an Admin switches off for the check: Today's receipt says so at once, the routine's row stops counting it, and a Member can't switch it", async () => {
    const agent = fresh()
    await agent.preload()
    agent.setDemo({ scenario: 'Quiet day' })
    expect(agent.read().todayScene.offTools).toBeUndefined()
    await agent.setSetting(CHECK_OFF_SETTING, 'gorgias')
    expect(agent.read().todayScene.offTools).toEqual([{ tool: 'gorgias', name: 'Gorgias' }])
    expect(agent.getSnapshot().settings[CHECK_OFF_SETTING]).toBe('gorgias')
    // The store can't be left out, in the demo as in the product.
    await expect(agent.setSetting(CHECK_OFF_SETTING, 'shopify')).rejects.toMatchObject({ code: 'invalid' })
    agent.setDemo({ scenario: 'Quiet day', viewAs: 'member' })
    await expect(agent.setSetting(CHECK_OFF_SETTING, null)).rejects.toMatchObject({ code: 'forbidden' })
    expect(agent.read().todayScene.offTools).toEqual([{ tool: 'gorgias', name: 'Gorgias' }])
  })

  test("a tool switched off for the check is dropped from Today as the server's check would, by one rule: only a tool on the Tools page counts", async () => {
    const agent = fresh()
    await agent.preload()
    // What Today draws: the receipt's off rows and skipped rows come through these, not the raw scene.
    const today = () => { const ctx: Ctx = { S: 1, noStages: true, agent: agent.getSnapshot(), data: agent.read() }; return { off: offTools(ctx).map(t => t.tool), skipped: skippedTools(ctx).map(t => t.tool), data: ctx.data } }
    // Quiet day: Klaviyo is connected and signed out, so it is skipped; switched off, it is named off instead.
    agent.setDemo({ scenario: 'Quiet day' })
    expect(today().skipped).toEqual(['klaviyo'])
    await agent.setSetting(CHECK_OFF_SETTING, 'klaviyo')
    expect(today()).toMatchObject({ off: ['klaviyo'], skipped: [] })
    // A connected tool is named off, its checks leave the receipt, and Stripe (not on the page) is never named.
    await agent.setSetting(CHECK_OFF_SETTING, 'gorgias\nstripe')
    const quiet = today()
    expect(quiet.off).toEqual(['gorgias'])
    expect(quiet.data.todayScene.receipt!.some(r => PROBLEM_KINDS[r.key].tools.includes('gorgias'))).toBe(false)
    expect(quiet.data.todayScene.receipt!.some(r => PROBLEM_KINDS[r.key].tools.includes('stripe'))).toBe(true)
    // Partly checked: Stripe couldn't be read and is connected. Switched off, its skipped row and its status card go.
    agent.setDemo({ scenario: 'Partly checked' })
    await agent.setSetting(CHECK_OFF_SETTING, null)
    const before = today()
    expect(before.skipped).toEqual(['stripe'])
    expect(before.data.problems.some(p => p.id.includes('_incomplete_'))).toBe(true)
    await agent.setSetting(CHECK_OFF_SETTING, 'stripe')
    const partly = today()
    expect(partly).toMatchObject({ off: ['stripe'], skipped: [] })
    expect(partly.data.todayScene.skippedTool).toBeNull()
    expect(partly.data.problems.some(p => p.id.includes('_incomplete_'))).toBe(false)
    expect(partly.data.problems.length).toBe(before.data.problems.length - 1)
    // The Normal day's brand has no Stripe connected: nothing to name as left out.
    agent.setDemo({ scenario: 'Normal' })
    await agent.setSetting(CHECK_OFF_SETTING, 'stripe')
    expect(today().off).toEqual([])
  })

  test("a tool switched off for the check leaves the newest run's report: not checked, and said to be off, as the product's report does", async () => {
    const agent = fresh()
    await agent.preload()
    const reports = async (scenario: (typeof SCENARIOS)[number]) => {
      agent.setDemo({ scenario })
      const out: string[] = []
      for (const run of (await agent.routineRunHistory(MORNING)).runs) {
        const m = (await agent.routineRunChat(MORNING, run.chatId!)).messages[0]!
        out.push(m.role === 'agent' && m.part.type === 'text' ? m.part.text : '')
      }
      return out
    }
    const before = { quiet: await reports('Quiet day'), normal: await reports('Normal') }
    expect(before.quiet[0]).toContain('I checked Shopify, Stripe, Gorgias, ShipBob, Loop and Triple Whale.')
    await agent.setSetting(CHECK_OFF_SETTING, 'gorgias')
    const quiet = await reports('Quiet day')
    expect(quiet[0]!.split('\n')[0]).toBe('I checked Shopify, Stripe, ShipBob, Loop and Triple Whale. Nothing I read needs you today.')
    expect(quiet[0]).toContain('Gorgias is switched off for this check.')
    const normal = await reports('Normal')
    expect(normal[0]!.split('\n')[0]).toBe('I checked Shopify and ShipBob and found 5 things for Today.')
    expect(normal[0]).toContain('Gorgias is switched off for this check.')
    // An older run ran with it on, so its report is unchanged.
    expect(normal.slice(1)).toEqual(before.normal.slice(1))
    expect(quiet.slice(1)).toEqual(before.quiet.slice(1))
    expect(before.normal.slice(1).every(t => t.includes('Gorgias') && !t.includes('switched off'))).toBe(true)
    // A tool the run couldn't read: switched off, it is named off and no longer one it couldn't read (Partly checked's Stripe).
    await agent.setSetting(CHECK_OFF_SETTING, null)
    const partlyBefore = await reports('Partly checked')
    expect(partlyBefore[0]).toContain("I couldn't read:\n- Stripe")
    await agent.setSetting(CHECK_OFF_SETTING, 'stripe')
    const partly = await reports('Partly checked')
    expect(partly[0]).toContain('Stripe is switched off for this check.')
    expect(partly[0]).not.toContain("I couldn't read")
    expect(partly[0]).not.toMatch(/- Stripe/)
    expect(partly[0]!.split('\n')[0]).not.toContain('Stripe')
    expect(partly.slice(1)).toEqual(partlyBefore.slice(1))
    // Quiet day's Stripe isn't on the sample Tools page, so it is no connection to switch off: its report is as it was.
    await agent.setSetting(CHECK_OFF_SETTING, 'stripe')
    expect(await reports('Quiet day')).toEqual(before.quiet)
  })

  test("the demo's check reports never name a tool the check has no kinds for, as checked or as unread, in any scenario", async () => {
    const agent = fresh()
    await agent.preload()
    // The store and the tools the check can leave out: the server's tools with kinds (Slack has none).
    const allowed = new Set<string>([...CHECK_OFF_TOOLS, 'shopify' as const].map(t => CHECK_TOOL_NAMES[t]))
    const checkedIn = (text: string): string[] => /^I checked (.+?)(?: and found \d+ things? for Today\.|\. )/.exec(text)?.[1]?.split(/, | and /) ?? []
    let named = 0
    for (const scenario of SCENARIOS) {
      agent.setDemo({ scenario })
      if (!agent.read().routines.some(r => r.id === MORNING)) continue
      for (const run of (await agent.routineRunHistory(MORNING)).runs) {
        const m = (await agent.routineRunChat(MORNING, run.chatId!)).messages[0]!
        const text = m.role === 'agent' && m.part.type === 'text' ? m.part.text : ''
        // The whole report: no tool without kinds in "I checked", in the "I couldn't read" list or anywhere else.
        for (const tool of checkedIn(text)) { expect(allowed.has(tool), `${scenario}: "${tool}"`).toBe(true); named++ }
        // Its cards included: a card that cites a tool the check can't read is another routine's find.
        expect(text, scenario).not.toMatch(/Amazon|Xero|Meta Ads|Slack/)
      }
    }
    expect(named).toBeGreaterThan(20)
  })

  test("the check's count is one number: its run, its report and Activity's line, whatever else is on Today", async () => {
    const agent = fresh()
    await agent.preload()
    agent.setDemo({ scenario: 'Normal' })
    const run = (await agent.routineRunHistory(MORNING)).runs[0]!
    const m = (await agent.routineRunChat(MORNING, run.chatId!)).messages[0]!
    const report = m.role === 'agent' && m.part.type === 'text' ? m.part.text : ''
    expect(report.split('\n').filter(l => l.startsWith('- **'))).toHaveLength(5)
    expect(run.result).toBe('found 5 things')
    const rows = activityRows({ S: 1, noStages: true, agent: agent.getSnapshot(), data: agent.read() })
    expect(rows.find(r => r.text.startsWith('Morning check'))?.text).toBe('Morning check: read 3 tools, found 5 things')
    // The payout card is still on Today, and its own routine is the one that found it.
    expect(agent.read().problems.map(p => p.id)).toContain('payout')
    expect(rows.map(r => r.text)).toContain('Amazon payout check: found a $1,240 gap')
  })

  test("a Member's Activity has the check's line filled in too, with no steps to open", () => {
    const agent = fresh()
    const lines = () => activityRows({ S: 1, noStages: true, agent: agent.getSnapshot(), data: agent.read() })
    agent.setDemo({ scenario: 'Normal' })
    const admin = lines()
    agent.setDemo({ scenario: 'Normal', viewAs: 'member' })
    const member = lines()
    expect(member.map(r => [r.text, r.result])).toEqual(admin.map(r => [r.text, r.result]))
    expect(member.filter(r => /[{}]/.test(r.text + r.result))).toEqual([])
    expect(member.find(r => r.text.startsWith('Morning check'))).toMatchObject({ text: 'Morning check: read 3 tools, found 5 things', trace: undefined })
  })

  test('the built-in check runs four times a day on weekdays; a scenario with its own check lists that day\'s runs', async () => {
    const agent = fresh()
    await agent.preload()
    const morning = (scenario: (typeof SCENARIOS)[number]) => { agent.setDemo({ scenario }); return agent.read().routines.find(r => r.id === MORNING)! }
    const plain = (s: string) => s.replaceAll('\u00a0', ' ')
    const normal = morning('Normal')
    expect(normal).toMatchObject({ builtIn: true, by: 'Inhouse', drafts: false })
    expect(plain(scheduleChip(normal))).toBe('7:30 AM daily · 11:30 AM, 2:00 PM, 6:00 PM weekdays')
    expect(plain(scheduleChip(morning('Quiet day')))).toBe('7:30 AM daily · 11:30 AM, 2:00 PM, 6:00 PM weekdays')
    // The newest run listed is the one the routine's row says ran last.
    for (const scenario of ['Normal', 'Busy morning', 'Partly checked', 'Quiet day', 'Check failed', 'All handled', 'Store disconnected'] as const) {
      const r = morning(scenario)
      expect((await agent.routineRunHistory(MORNING)).runs[0]!.at.ms, scenario).toBe(r.last!.at.ms)
    }
    agent.setDemo({ scenario: 'Checking now' })
    expect((await agent.routineRunHistory(MORNING)).runs[0]!.outcome).toBe('running')
  })

  test('the team routines show each kind of run: a summary, folded quiet runs, a private one and an open question', async () => {
    const agent = fresh()
    agent.setDemo({ scenario: 'Normal' })
    const lines = async (name: string) => runRows((await agent.routineRunHistory(routineIdOf(name))).runs, agent.read().routines.find(r => r.id === MORNING)!.last!.at.ms + 1_800_000).map(l => [l.kind, l.text])
    expect(await lines('Held orders check')).toEqual([['plain', 'Drafted 1 approval'], ['quiet', '3 quiet runs · Nothing to report'], ['plain', 'Sent 1 notice to #ops-alerts']])
    expect(await lines('Refund ticket watch')).toEqual([['waiting', 'Waiting on Dana to answer a question'], ['private', 'Finished · Private to Dana']])
    expect(await lines('Weekly numbers report')).toEqual([['plain', 'Saved 3 files']])
    // The rows show what the sample's last run called, including the routine that posted to Slack.
    const byName = (name: string) => agent.read().routines.find(r => r.name === name)!
    expect(byName('Amazon payout check').last).toMatchObject({ tools: ['amazon', 'xero', 'slack'], write: 'slack' })
    expect(byName('Weekly numbers report').last).toMatchObject({ tools: ['shopify', 'meta-ads'] })
    expect(byName('Refund ticket watch').last).toMatchObject({ openQuestion: { isSelf: false, waitingOn: 'Dana Kim' } })
  })

  test('a run opens with the files it saved: a picture, and ones the preview shows', async () => {
    const agent = fresh()
    agent.setDemo({ scenario: 'Normal' })
    const { files } = RoutineRunChatSchema.parse(await agent.routineRunChat(WEEKLY, (await agent.routineRunHistory(WEEKLY)).runs[0]!.chatId!))
    expect(files.map(f => [f.name, f.contentType])).toEqual([
      ['refunds-by-product.svg', 'image/svg+xml'], ['weekly-numbers-dashboard.html', 'text/html'],
      ['weekly-numbers.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ])
    for (const f of files) expect(agent.fileDownloadUrl(f.fileId)).not.toBeNull()
  })

  test('a run opens with the approval it drafted, and the card on Approvals links back to that run', async () => {
    const agent = fresh()
    agent.setDemo({ scenario: 'Normal' })
    const held = routineIdOf('Held orders check')
    const run = (await agent.routineRunHistory(held)).runs[0]!
    const { approvals } = RoutineRunChatSchema.parse(await agent.routineRunChat(held, run.chatId!))
    expect(approvals!.map(c => [c.title, c.state, c.routineRun])).toEqual([
      ['Remove a tag from order 4470', 'waiting', { routineId: held, routineName: 'Held orders check', runChatId: run.chatId, runAt: run.at }],
    ])
    expect((await agent.actions({ states: ['waiting'] })).find(c => c.id === approvals![0]!.id)!.routineRun).toEqual(approvals![0]!.routineRun)
    // A member sees only their own cards, so the run opens without a teammate's.
    agent.setDemo({ scenario: 'Normal', viewAs: 'member' })
    expect((await agent.routineRunChat(held, run.chatId!)).approvals).toEqual([])
  })
})
