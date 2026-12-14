// The demo's Today and New Task scenes (today-scenes.json): the scenarios that show each scene, and the scenes of
// Normal, Quiet day and Check failed. Loaded on its own after Today's first load (mock-data.ts `scenesReady`), so the
// first load doesn't carry this sample data. Built once; bad sample data throws.
import scenesRaw from '@sample/today-scenes.json'
import { keepTimesTogether } from './clock'
import { sampleAt } from './data'
import { demoDateOf } from './demo-clock'
import { CHECK_FAILED, DATA, ME_ID, NOTHING_YET, QUIET_DAY, WITHOUT_ACTION_CHATS, tools, withMorningLast, withoutAddressTools } from './mock-data'
import type { ProblemSeed } from './data'
import { findingsOf, picksOf, progressOf, receiptOf } from './sample-scenes'
import type { AgentData, Problem, Scenario, ToolDetail } from './types'
import { hasDraft } from '../state/derive'

const scenes = keepTimesTogether(scenesRaw).scenes

export function buildScenes(): { data: Partial<Record<Scenario, AgentData>>; problems: ProblemSeed[] } {
  /** The areas of a scenario's Today cards: the server leaves their leads out of the picks. */
  const areasOf = (d: AgentData) => d.problems.map(p => p.area)
  const picks = picksOf('the Normal scenario', scenes.Normal.picks, areasOf(DATA))
  /** Normal with the day's picks from this morning's check; nothing set aside today, no check running. */
  const normal: AgentData = { ...DATA, todayScene: { ...DATA.todayScene, picks } }
  /** A busier morning than Normal's: six findings across Shopify and Stripe, in all three bands (the design board's). */
  const busyFindings = findingsOf('the Busy morning scenario', scenes['Busy morning'].findings)
  const busy = (id: string, what: string): Problem => {
    const p = busyFindings.find(x => x.id === id)
    if (!p) throw new Error(`Sample data: ${what} names "${id}", which isn't a Busy morning finding.`)
    return p
  }
  /** The problems with a draft: they wait in Approvals whatever Today shows. */
  const drafts = DATA.problems.filter(p => hasDraft(p))
  /** The morning check's last run, yesterday at 6:01 AM: what a scenario whose check hasn't finished today shows. */
  const yesterdaysCheck = withMorningLast({ at: sampleAt('the morning check yesterday', '-1d 06:01'), result: 'found 6 things' })
  const busyMorning: AgentData = { ...normal, chat: WITHOUT_ACTION_CHATS, problems: [...drafts, ...busyFindings] }
  /** This morning's check couldn't read one tool: the busy morning's other cards, and the server's `incomplete` card naming it. */
  const partly = scenes['Partly checked']
  const partlyAt = sampleAt('the Partly checked scenario', '0d 06:03')
  const partlyCard: Problem = {
    id: `p_check_${demoDateOf(partlyAt)}_incomplete_demo0000000000000000000`, sev: partly.card.sev, area: 'Orders', title: partly.card.title, sub: partly.card.sub, logos: [partly.skippedTool],
    cost: { minor: 0, currency: 'USD' }, costNote: '', next: partly.card.next, doneText: 'Nothing done yet', found: [], sources: [],
    draft: { title: partly.card.next, lines: [], cta: 'Approve' }, draftedAt: partlyAt,
  }
  const partlyChecked: AgentData = { ...busyMorning, problems: [...drafts, ...busyFindings.filter(p => !p.logos.includes(partly.skippedTool)), partlyCard],
    todayScene: { ...normal.todayScene, skippedTool: partly.skippedTool } }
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
  const firstCheckDetails = { ...tools.details, ...Object.fromEntries(firstCheckTools.map(k => [k, ready(tools.details[k]!)])) }
  if (firstCheckTools.length !== scenes['First check due'].tools.length) throw new Error('Sample data: the First check due scenario names an unknown tool.')
  const storeTools = DATA.tools.connected.filter(k => k !== 'shopify')
  const unreadableSince = sampleAt('the Tools unreadable scenario', scenes['Tools unreadable'].at)
  const data: Partial<Record<Scenario, AgentData>> = {
    Normal: normal,
    'Quiet day': { ...QUIET_DAY,
      todayScene: { ...normal.todayScene, receipt: receiptOf('the Quiet day scenario', scenes['Quiet day'].receipt), picks: picksOf('the Quiet day scenario', scenes['Quiet day'].picks, areasOf(QUIET_DAY)) } },
    // Yesterday's cards still open, beside the status card.
    'Check failed': { ...CHECK_FAILED, todayScene: { ...normal.todayScene, previous: scenes['Check failed'].previous.map(id => busy(id, "the Check failed scenario's cards from yesterday")) } },
    'Busy morning': busyMorning,
    'Partly checked': partlyChecked,
    // The morning check is reading the store now: no cards of today's yet, its progress, and yesterday's picks.
    'Checking now': { ...normal, chat: WITHOUT_ACTION_CHATS, problems: drafts, routines: yesterdaysCheck,
      todayScene: { ...normal.todayScene, progress: progressOf('the Checking now scenario', scenes['Checking now']) } },
    // Every card of the busy morning set aside today: none left on Today, each in the handled list with its record.
    'All handled': { ...normal, chat: WITHOUT_ACTION_CHATS, problems: drafts, todayScene: { ...normal.todayScene, handled } },
    // An established store disconnected after its first check: no cards, the checks paused, yesterday's last run.
    'Store disconnected': { ...normal, chat: WITHOUT_ACTION_CHATS, problems: drafts, routines: yesterdaysCheck, tools: { ...DATA.tools, connected: storeTools, readDone: storeTools.length } },
    // Today's cards couldn't be read (route 57 failed): no cards and no scene, so Today shows the error with its Retry, never a quiet day.
    "Couldn't load": { ...DATA, chat: WITHOUT_ACTION_CHATS, problems: [], resources: { ...DATA.resources, problems: { status: 'error', error: 'unavailable' } } },
    // The store is connected and its first check hasn't run: nothing read yet, the tools today-scenes.json names readable.
    'First check due': { ...DATA, ...NOTHING_YET, routines: DATA.routines.filter(r => !r.inChat).map(({ last: _last, ...r }) => r),
      tools: { ...withoutAddressTools({ ...DATA.tools, details: firstCheckDetails }), connected: firstCheckTools, channels: [], beingConnected: [], readDone: firstCheckTools.length } },
    // Shopify is the only tool connected: its picks show their topics.
    'Shopify only': { ...DATA, chat: WITHOUT_ACTION_CHATS, tools: { ...withoutAddressTools(DATA.tools), connected: ['shopify'], channels: [], beingConnected: [], readDone: 1 },
      todayScene: { ...DATA.todayScene, picks: picksOf('the Shopify only scenario', scenes['Shopify only'].picks, areasOf(DATA)) } },
    // Every connected tool's login expired: they stay connected, and none can be read.
    'Tools unreadable': { ...normal, chat: WITHOUT_ACTION_CHATS,
      tools: { ...withoutAddressTools(DATA.tools), connection: Object.fromEntries(DATA.tools.connected.map(k => [k, { status: 'disconnected' as const, since: unreadableSince }])) } },
  }
  return { data, problems: [partlyCard, ...busyFindings] }
}
