// The demo's Today and New Task scenes (today-scenes.json): the scenarios that show each scene, and the scenes of
// Normal, Quiet day and Check failed. Loaded on its own after Today's first load (mock-data.ts `scenesReady`), so the
// first load doesn't carry this sample data. Built once; bad sample data throws.
import scenesRaw from '@sample/today-scenes.json'
import { keepTimesTogether } from './clock'
import { runsOf, sampleAt } from './data'
import { demoDateOf } from './demo-clock'
import { CHECK_FAILED, DATA, ME_ID, MORNING_CHECK, NOTHING_YET, QUIET_DAY, memberIdOf, signedOut, WITHOUT_ACTION_CHATS, tools, withMorningLast, withoutAddressTools } from './mock-data'
import type { CheckRun } from './mock-data'
import type { ProblemSeed, RawCheckReport } from './data'
import { findingsOf, leftOutOf, picksOf, progressOf, receiptOf, reorderCardOf, skippedOf } from './sample-scenes'
export { checkWithout } from './sample-scenes'
import type { AgentData, Problem, Scenario, ToolDetail } from './types'
import { hasDraft } from '../state/derive'
import { doOrAsk } from '../lib/admins'
import { KIND_ACTIONS } from '../../shared/contract/today-actions'
import { turnOnTool } from '../../shared/turn-on-tool'

const scenes = keepTimesTogether(scenesRaw).scenes

/** A scene's own runs of the morning check as today-scenes.json writes them, each with what it wrote. */
type RawCheckRun = Parameters<typeof runsOf>[1][number] & { report: RawCheckReport }
const checkRuns = (raw: unknown): CheckRun[] => {
  const written = raw as readonly RawCheckRun[]
  const runs = runsOf('Morning check', written.map(({ report: _report, ...r }) => r))
  return runs.map((run, i) => ({ run, report: { check: written[i]!.report } }))
}

export function buildScenes(): { data: Partial<Record<Scenario, AgentData>>; problems: ProblemSeed[]; checks: Partial<Record<Scenario, CheckRun[]>> } {
  const picks = picksOf('the Normal scenario', scenes.Normal.picks, DATA)
  /** Normal with the day's picks from this morning's check; nothing set aside today, no check running. */
  const normal: AgentData = { ...DATA, todayScene: { ...DATA.todayScene, picks } }
  /** A busier morning than Normal's: six findings across Shopify and Stripe, in all three bands (the design board's). */
  const busyFindings = [...findingsOf('the Busy morning scenario', scenes['Busy morning'].findings), reorderCardOf("the Busy morning scenario's reorder", scenes['Busy morning'].reorder)]
  const busy = (id: string, what: string): Problem => {
    const p = busyFindings.find(x => x.id === id)
    if (!p) throw new Error(`Sample data: ${what} names "${id}", which isn't a Busy morning finding.`)
    return p
  }
  /** The problems with a draft: they wait in Approvals whatever Today shows. */
  const drafts = DATA.problems.filter(p => hasDraft(p))
  /** The morning check's last run, yesterday at 7:30 AM: what a scenario whose check hasn't finished today shows. */
  const yesterdaysCheck = withMorningLast({ at: sampleAt('the morning check yesterday', '-1d 07:30'), result: 'found 6 things' })
  /** The busy morning's tools: Normal's, and the ones its other findings came from. */
  const more = Object.entries(scenes['Busy morning'].tools).map(([k, t]): [string, ToolDetail] => [k, { ...t, since: sampleAt(`the Busy morning scenario's ${t.name}`, t.since) }])
  const busyTools: AgentData['tools'] = { ...DATA.tools, connected: [...DATA.tools.connected, ...more.map(([k]) => k)], details: { ...DATA.tools.details, ...Object.fromEntries(more) }, readDone: DATA.tools.readDone + more.length }
  const busyProblems = [...drafts, ...busyFindings]
  /** The day's first check, at 7:30 AM, as the scenes but Normal's and Busy morning's have it. */
  const thisMorning = withMorningLast({ at: sampleAt('the morning check today', '0d 07:30'), result: 'found 6 things' })
  const busyDay: AgentData = { ...normal, chat: WITHOUT_ACTION_CHATS, problems: busyProblems, tools: busyTools, routines: thisMorning,
    todayScene: { ...normal.todayScene, picks: picksOf('the Busy morning scenario', scenes['Busy morning'].picks, { tools: busyTools, problems: busyProblems }) } }
  /** The busy morning's store check runs four times today: the 7:30 AM check found one card and moved one to Now. */
  const checks = scenes['Busy morning'].check
  const clockOf = (hhmm: string) => {
    const [hour, minute] = hhmm.split(':').map(Number)
    if (hour === undefined || minute === undefined || !(hour < 24) || !(minute < 60)) throw new Error(`Sample data: the Busy morning scenario's check runs at "${hhmm}".`)
    return { hour, minute }
  }
  const [lastAt, nextAt] = [checks.lastAt, checks.nextAt].map(v => sampleAt("the Busy morning scenario's check", v))
  if (!lastAt || !nextAt) throw new Error("Sample data: the Busy morning scenario's check needs its last and next times.")
  for (const id of [...Object.keys(checks.found), ...checks.movedToNow]) busy(id, "the Busy morning scenario's check")
  const busyMorning: AgentData = {
    ...busyDay,
    routines: withMorningLast({ at: lastAt, result: 'found 6 things' }, nextAt).map(r => (r.id === MORNING_CHECK ? { ...r, times: checks.times.map(clockOf) } : r)),
    todayCheck: { lastAt, nextAt, newAt: Object.fromEntries(Object.entries(checks.found).map(([id, v]) => [id, sampleAt("the Busy morning scenario's check", v)])), escalatedIds: [...checks.movedToNow] },
  }
  /**
   * What the busy morning's buttons can do, and two fixes the team started: one the agent is at, one that stopped part
   * way. The words are the server's (can.ts, fix-result.ts); a switched-off tool's are made as the server makes them.
   */
  const fixes = scenes['Busy morning'].fixes
  const FIXES = "the Busy morning scenario's fixes"
  for (const id of [...Object.keys(fixes.can), ...Object.keys(fixes.open)]) busy(id, FIXES)
  const turnOn = (id: string): string => {
    const need = Object.entries(KIND_ACTIONS).find(([k]) => k === scenes['Busy morning'].findings.find(f => f.id === id)?.kind)?.[1].need
    if (need?.by !== 'tool') throw new Error(`Sample data: ${FIXES} have a tool to turn on for "${id}", whose problem needs none.`)
    return `${doOrAsk(null, turnOnTool(need, { name: need.names[0]!, title: null }))}.`
  }
  busyMorning.todayFixes = {
    closed: [], can: Object.fromEntries(Object.entries(fixes.can).map(([id, c]) => [id, 'step' in c ? { ...c, step: { ...c.step, text: turnOn(id) } } : c])) as AgentData['todayFixes']['can'],
    open: Object.fromEntries(Object.entries(fixes.open).map(([id, f]) => [id, { ...f, by: memberIdOf(f.by), startedAt: sampleAt(FIXES, f.startedAt), taskId: null }])) as AgentData['todayFixes']['open'],
  }
  /** This morning's check couldn't read one tool: the busy morning's other cards, and the server's `incomplete` card naming it. */
  const partly = scenes['Partly checked']
  const partlyAt = sampleAt('the Partly checked scenario', '0d 07:33')
  const partlyCard: Problem = {
    id: `p_check_${demoDateOf(partlyAt)}_incomplete_demo0000000000000000000`, sev: partly.card.sev, area: 'Orders', title: partly.card.title, sub: partly.card.sub, logos: [partly.skippedTool],
    cost: { minor: 0, currency: 'USD' }, costNote: '', next: partly.card.next, doneText: 'Nothing done yet', found: [], sources: [],
    draft: { title: partly.card.next, lines: [], cta: 'Approve' }, draftedAt: partlyAt,
  }
  for (const id of Object.keys(partly.can)) busy(id, "the Partly checked scenario's buttons")
  const partlyChecked: AgentData = { ...busyDay, todayFixes: { ...busyDay.todayFixes, can: partly.can as AgentData['todayFixes']['can'] }, problems: [...drafts, ...busyFindings.filter(p => !p.logos.includes(partly.skippedTool)), partlyCard],
    routines: withMorningLast({ at: sampleAt('the Partly checked scenario', '0d 07:30'), result: 'found 5 things' }),
    todayScene: { ...busyDay.todayScene, skippedTool: partly.skippedTool, skippedTools: [skippedOf('the Partly checked scenario', partly.skipped)] } }
  const handledReasons = ['done', 'snoozed', 'dismissed'] as const
  const handled = scenes['All handled'].handled.map(([id, reason, when], i) => {
    const item = busy(id, 'the All handled scenario')
    const why = handledReasons.find(r => r === reason)
    if (!why) throw new Error(`Sample data: the All handled scenario sets "${id}" aside as "${reason}", not done, snoozed or dismissed.`)
    const at = sampleAt('the All handled scenario', when)
    return { item, aside: { reason: why, at, by: ME_ID, loggedAt: at, rev: i + 1 } }
  })
  const firstCheckTools = scenes['First check due'].tools.filter(k => Object.hasOwn(tools.details, k))
  // Its tools are connected and readable: none still being set up (no progress, no going-live date), each connected this morning.
  const firstCheckSince = sampleAt('the First check due scenario', scenes['First check due'].connectedAt)
  const ready = ({ progress: _progress, liveBy: _liveBy, ...d }: ToolDetail): ToolDetail => ({ ...d, since: d.since ?? firstCheckSince })
  // The running check skips a tool whose sign-in ran out.
  const { lost } = scenes['Checking now']
  const lostSince = sampleAt('the Checking now scenario', lost.since)
  const checkingTools = signedOut(DATA.tools, [lost.tool], lostSince)
  // The tool a check skipped for its sign-in is one this brand connected, and Tools shows it signed out too.
  const withLost = (what: string, skipped: { tool: string; connectedAt: string; lostAt: string }): AgentData['tools'] => {
    const { tool } = skipped
    return signedOut({ ...DATA.tools, connected: [...DATA.tools.connected, tool], beingConnected: DATA.tools.beingConnected.filter(k => k !== tool), readDone: DATA.tools.readDone + 1,
      details: { ...DATA.tools.details, [tool]: { ...ready(tools.details[tool]!), since: sampleAt(what, skipped.connectedAt), conn: `${tools.details[tool]!.name} official connection` } } }, [tool], sampleAt(what, skipped.lostAt))
  }
  const firstCheckDetails = { ...tools.details, ...Object.fromEntries(firstCheckTools.map(k => [k, ready(tools.details[k]!)])) }
  if (firstCheckTools.length !== scenes['First check due'].tools.length) throw new Error('Sample data: the First check due scenario names an unknown tool.')
  const storeLostAt = sampleAt('the Store disconnected scenario', scenes['Store disconnected'].since)
  const { card: storeWords, at: storeCardWhen } = scenes['Store disconnected']
  const storeCardAt = sampleAt('the Store disconnected scenario', storeCardWhen)
  const storeCard: Problem = { ...partlyCard, id: `p_check_${demoDateOf(storeCardAt)}_not_connected_demo0000000000000000000`, title: storeWords.title, sub: storeWords.sub, logos: ['shopify'], next: storeWords.next,
    draft: { title: storeWords.next, lines: [], cta: 'Approve' }, draftedAt: storeCardAt }
  const unreadableSince = sampleAt('the Tools unreadable scenario', scenes['Tools unreadable'].at)
  const shopifyOnly = { ...withoutAddressTools(DATA.tools), connected: ['shopify'], channels: [], beingConnected: [], readDone: 1 }
  const data: Partial<Record<Scenario, AgentData>> = {
    // Its check left something out for one of the team's rules, which Today names under the cards.
    Normal: { ...normal, todayScene: { ...normal.todayScene, leftOut: leftOutOf('the Normal scenario', scenes.Normal.leftOut) } },
    'Quiet day': { ...QUIET_DAY, tools: withLost('the Quiet day scenario', scenes['Quiet day'].skipped),
      todayScene: { ...normal.todayScene, receipt: receiptOf('the Quiet day scenario', scenes['Quiet day'].receipt), skippedTools: [skippedOf('the Quiet day scenario', scenes['Quiet day'].skipped)], durationMs: scenes['Quiet day'].tookSeconds * 1000, picks: picksOf('the Quiet day scenario', scenes['Quiet day'].picks, QUIET_DAY) } },
    // The last full check's cards still open, beside the status card, and how far the stopped check got.
    'Check failed': { ...CHECK_FAILED, todayScene: { ...normal.todayScene, previous: scenes['Check failed'].previous.map(id => busy(id, "the Check failed scenario's open cards")),
      stoppedMeta: { failedStep: scenes['Check failed'].stopped.failedStep, readAreas: [...scenes['Check failed'].stopped.readAreas] } } },
    'Busy morning': busyMorning,
    'Partly checked': partlyChecked,
    // The store check is reading the tools now: no cards of today's yet, its progress, and yesterday's picks.
    'Checking now': { ...normal, chat: WITHOUT_ACTION_CHATS, problems: drafts, routines: yesterdaysCheck, tools: checkingTools,
      todayScene: { ...normal.todayScene, progress: progressOf('the Checking now scenario', scenes['Checking now']) } },
    // Every card of the busy morning set aside today: none left on Today, each in the handled list with its record.
    'All handled': { ...normal, tools: withLost('the All handled scenario', scenes['All handled'].skipped), chat: WITHOUT_ACTION_CHATS, problems: drafts, routines: thisMorning, todayScene: { ...normal.todayScene, handled, skippedTools: [skippedOf('the All handled scenario', scenes['All handled'].skipped)] } },
    // An established store whose connection ended after its first check: no cards but the server's card for it, the checks
    // paused, yesterday's last run.
    'Store disconnected': { ...normal, chat: WITHOUT_ACTION_CHATS, problems: [...drafts, storeCard], routines: yesterdaysCheck, tools: signedOut(DATA.tools, ['shopify'], storeLostAt) },
    // Today's cards couldn't be read (route 57 failed): no cards and no scene, so Today shows the error with its Retry, never a quiet day.
    "Couldn't load": { ...DATA, chat: WITHOUT_ACTION_CHATS, problems: [], resources: { ...DATA.resources, problems: { status: 'error', error: 'unavailable' } } },
    // The store is connected and its first check is about to start: nothing read yet, the tools today-scenes.json names readable.
    'First check due': { ...DATA, ...NOTHING_YET, routines: withMorningLast().filter(r => !r.inChat).map(({ last: _last, ...r }) => r),
      tools: { ...withoutAddressTools({ ...DATA.tools, details: firstCheckDetails }), connected: firstCheckTools, channels: [], beingConnected: [], readDone: firstCheckTools.length } },
    // Shopify is the only tool connected: its picks show their topics.
    'Shopify only': { ...DATA, chat: WITHOUT_ACTION_CHATS, tools: shopifyOnly,
      todayScene: { ...DATA.todayScene, picks: picksOf('the Shopify only scenario', scenes['Shopify only'].picks, { tools: shopifyOnly, problems: DATA.problems }) } },
    // Every connected tool's login expired: they stay connected, and none can be read.
    'Tools unreadable': { ...normal, chat: WITHOUT_ACTION_CHATS,
      tools: signedOut(withoutAddressTools(DATA.tools), DATA.tools.connected, unreadableSince) },
  }
  const sceneRuns: Partial<Record<Scenario, CheckRun[]>> = Object.fromEntries((['Busy morning', 'Partly checked', 'Quiet day', 'Check failed', 'Checking now', 'All handled', 'Store disconnected'] as const)
    .map(sc => [sc, checkRuns(scenes[sc].runs)]))
  return { data, problems: [partlyCard, storeCard, ...busyFindings], checks: sceneRuns }
}
