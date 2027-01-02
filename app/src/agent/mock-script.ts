// What the demo agent answers with: the scripted replies, and the reading of a request for a routine or a skill. It loads with
// the first run (mock-chat.ts), not with the page: Today's JS budget (scripts/check-bundle.mjs) has no room for it.
import chatScriptRaw from '@sample/chat-script.json'
import { keepTimesTogether } from './clock'
import { clockTimeOf, seedChat, seedTable } from './data'
import { demoNow, nextLocalRunOf } from './demo-clock'
import { listNames, skillMaker } from '../state/derive'
import { dayIndexOf, sampleQuestions } from '../state/sample-questions'
import { display } from '../state/display'
import { calendarOf } from '../lib/format'
import { madeSkillBody } from './made-skill'
import { pendingDelete } from './mock-pending-question'
import { DEMO_FILES } from './demo-files'
import sampleAnswers from '@sample/sample-answers.json'
import { isFirstDayScenario, isNoData } from './types'
import type { MessagePart } from '../../shared/contract/chat'
import type { TurnFile } from '../../shared/contract/runs'
import type { RoutineCard, SeedTurn, SkillCard, SkillDef, ToolsData, TablePart, Instant, ChatThread, AgentState, AgentData, DemoContext } from './types'
import type { Script, RunInfo } from './mock-saved'
import { LINK_REMOVED } from '../../shared/answer-links'
import { CHECK_OFF_SETTING, CHECK_OFF_TOOLS, checkToolsOff, webFetchMode, webSearchOn } from '../../shared/contract/settings-table'
import { CHECK_TOOL_NAMES } from '../../shared/contract/today-kinds'
import { FETCH_ATTACK_SAMPLES, DRAWN_DIAGRAM_TYPES, type DrawnDiagramType } from '../../shared/diagram-types'
import { BRAND_PRIVATE_SKILLS_MAX, PRIVATE_SKILLS_FULL_TEXT } from '../../shared/protocol/skill-caps'
import type { TraceKey } from './data'

const chatScript = keepTimesTogether(chatScriptRaw)

const cap1 = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
/** A question as typed, for matching a seeded one: case, spaces and the closing punctuation don't count. */
const norm = (q: string) => q.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.?!]+$/, '')

/** What the scripts take from the mock: its state and data, and the few things it keeps for them. */
export interface ScriptHost {
  demo: DemoContext
  state: AgentState
  startedAt: number
  runInfo: Map<string, RunInfo>
  k: { chats: ChatThread[]; tools: ToolsData; traceKey(t: string): TraceKey; meName(): string; changeSkill(name: string): void }
  read(): AgentData
  commit(next: Partial<AgentState>): boolean
  /** The settings write a page makes: its rev moves, so a page holding the old one gets a conflict. */
  setSetting(key: string, value: string | null): Promise<void>
}

// ---------- request parsing for scripted routine and skill replies ----------

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

/** A clock time read from a request: hours 0 to 23 and minutes. */
type Clock = { h: number; m: number }
/** Words that may follow a bare "at 7" when it is a time ("at 7 every day"), unlike "at 3 weeks of stock". A full stop
 * counts only when no digit follows ("at 9.30" is not 9 o'clock). */
const AFTER_BARE = "(?=\\s*(?:$|[,;:!?]|\\.(?!\\d)|(?:on|every|each|and|to|in|for|with|the|o['\u2019]clock|sharp|daily|weekly|tomorrow|tonight|morning|evening|night|afternoon)\\b))"
const DAY_WORD = '(?:mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?|day|morning|evening|night|afternoon|week|weekdays?|month)'
const WEEKDAY = '(?:mon|tues|wednes|thurs|fri|satur|sun)days?'
const PART_OF_DAY = '(?:morning|afternoon|evening|night)'
/** "the 5th", "the last day": a day of the month. */
const MONTH_DAY = 'the\\s+(?:\\d{1,2}(?:st|nd|rd|th)|last\\s+day)'
/** "every Monday", "each weekday", "daily", "monthly": the phrase that makes a request a schedule. */
const SCHEDULE_PHRASE = `(?:(?:every|each)\\s+${DAY_WORD}|daily|weekly|monthly(?=\\s+on\\s+the\\b))`
/** The days a schedule runs on: "every Monday", "each Tuesday and Thursday", "every week on Friday", "weekly on Friday".
 *  A weekday the task names ("send the Friday numbers") isn't one. */
const SCHEDULE_DAYS = new RegExp(`\\b(?:(?:every|each)\\s+(?:week,?\\s+on\\s+)?|weekly,?\\s+on\\s+)${WEEKDAY}(?:\\s*(?:,|and|&|or)\\s*(?:(?:every|each|on)\\s+)?${WEEKDAY})*`, 'gi')
/** The schedule phrase straight before its time, with a day or a part of the day between ("every week on Monday at 9",
 *  "every Monday morning at 6"). */
const SCHEDULE_LEAD = new RegExp(`\\b${SCHEDULE_PHRASE}(?:\\s+on\\s+(?:${WEEKDAY}|${MONTH_DAY}))?(?:\\s+(?:in\\s+the\\s+)?${PART_OF_DAY})?,?\\s+(?=at\\s)`, 'i')
/** Counts that follow a number and make it not an hour: "at 3 weeks of stock", "at 2 SKUs", "at 10 minutes past 9". */
const NOT_AN_HOUR = '(?!\\s*(?:%|(?:weeks?|days?|hours?|minutes?|units?|orders?|items?|skus?|products?|pieces?|percent|times|of)\\b))'
/** The time straight after the schedule phrase. A bare "at N" is a time whatever word follows ("Every morning at 6
 *  summarize refunds"), unless a count does ("every Monday at 3 orders late") or it goes on as a number ("at 9.30"). */
const LEAD_FORMS: [RegExp, 'ampm' | 'clock' | 'bare' | 'word'][] = [
  [/^at\s+(noon|midnight)\b/i, 'word'],
  [/^at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?![a-z])/i, 'ampm'],
  [/^at\s+(\d{1,2}):(\d{2})\b/, 'clock'],
  [new RegExp(`^at\\s+(\\d{1,2})(?![\\d:]|\\.\\d)${NOT_AN_HOUR}`, 'i'), 'bare'],
]
const TIME_FORMS: [RegExp, 'ampm' | 'clock' | 'bare'][] = [
  [/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?![a-z])/i, 'ampm'],
  [/\b(\d{1,2}):(\d{2})\b/, 'clock'],
  [new RegExp(`\\bat\\s+(\\d{1,2})${AFTER_BARE}`, 'i'), 'bare'],
]
/** A part of the day right after the time ("at 7 in the evening", "at 9 tonight"). */
const PART_AFTER = /^\s*(?:in\s+the\s+)?(?:mornings?|afternoons?|evenings?|nights?|tonight)\b/i
/** A time a form matched, or null when it can't be one ("at 25", "7:75", "13pm"). `ctx` is the text whose part of the day counts. */
const clockOf = (m: RegExpExecArray, form: 'ampm' | 'clock' | 'bare' | 'word', ctx: string): Clock | null => {
  if (form === 'word') return { h: m[1].toLowerCase() === 'noon' ? 12 : 0, m: 0 }
  let h = Number(m[1])
  const min = form === 'bare' ? 0 : Number(m[2] ?? 0)
  if (min > 59) return null
  if (form === 'ampm') {
    if (h < 1 || h > 12) return null
    const pm = m[3].toLowerCase() === 'pm'
    return { h: (h % 12) + (pm ? 12 : 0), m: min }
  }
  if (h > 23 || (form === 'bare' && (h < 1 || h > 12))) return null
  if (h <= 12) {
    if (/\bmornings?\b/i.test(ctx)) h %= 12
    else if (/\b(afternoons?|evenings?|nights?|tonight)\b/i.test(ctx)) h = h === 12 && /\b(evenings?|nights?|tonight)\b/i.test(ctx) ? 0 : (h % 12) + 12
    else if (h >= 1 && h <= 6) h += 12
  }
  return { h, m: min }
}
/**
 * The time a request names and where its text ends, or null when it names none or one that can't be ("at 25", "7:75",
 * "13pm"): the agent then asks for the time. The time straight after the schedule phrase wins over later times in the task
 * ("every day at 7 list what sold at 6"), and only its own part of the day counts. Morning means AM; afternoon, evening and
 * night mean PM. Otherwise a bare hour from 1 to 6 is PM ("at 4" is 4:00 PM) and from 7 to 11 AM. "16:00" is read as 24-hour.
 */
const timeAt = (q: string): { at: Clock; end: number } | null => {
  const lead = SCHEDULE_LEAD.exec(q)
  if (lead) {
    const rest = q.slice(lead.index + lead[0].length)
    for (const [re, form] of LEAD_FORMS) {
      const m = re.exec(rest)
      if (m) {
        const at = clockOf(m, form, lead[0] + (PART_AFTER.exec(rest.slice(m[0].length))?.[0] ?? ''))
        return at ? { at, end: lead.index + lead[0].length + m[0].length } : null
      }
    }
  }
  for (const [re, form] of TIME_FORMS) {
    const m = re.exec(q)
    if (m) {
      const at = clockOf(m, form, q)
      return at ? { at, end: m.index + m[0].length } : null
    }
  }
  for (const [re, h] of [[/\bnoon\b/i, 12], [/\bmidnight\b/i, 0]] as const) {
    const m = re.exec(q)
    if (m) return { at: { h, m: 0 }, end: m.index + m[0].length }
  }
  return null
}

/** A time listed after another ("at 8am and 2pm", "at 8:00, 12:00 and 16:00", "at 8am, noon and 5pm"): "and" or a comma first. */
const CHAINED_TIME = '(?:\\d{1,2}(?::\\d{2})?\\s*(?:am|pm)(?![a-z])|\\d{1,2}:\\d{2}\\b|noon\\b|midnight\\b)'
const CHAIN_NEXT = new RegExp(`^\\s*(?:,\\s*(?:and\\s+)?|\\s+and\\s+|\\s*&\\s*)(?:at\\s+)?(${CHAINED_TIME})`, 'i')
const CHAIN_FORMS: [RegExp, 'ampm' | 'clock'][] = [[/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i, 'ampm'], [/^(\d{1,2}):(\d{2})/, 'clock']]
const chainedClock = (t: string): Clock | null => {
  if (/^noon/i.test(t)) return { h: 12, m: 0 }
  if (/^midnight/i.test(t)) return { h: 0, m: 0 }
  for (const [re, form] of CHAIN_FORMS) {
    const m = re.exec(t)
    if (m) return clockOf(m, form, '')
  }
  return null
}

/** The most times a day a routine may have, and the least gap between two of them (also across midnight): the product's rule. */
const MAX_TIMES = 6
const MIN_GAP = 60
/** Every time a request names, earliest first, or null when it names none, or a list the product would refuse (7, a repeat, under an hour apart). */
const timesIn = (q: string): Clock[] | null => {
  const first = timeAt(q)
  if (!first) return null
  const all = [first.at]
  for (let rest = q.slice(first.end); ;) {
    const m = CHAIN_NEXT.exec(rest)
    if (!m) break
    const t = chainedClock(m[1])
    if (!t) return null
    all.push(t)
    rest = rest.slice(m[0].length)
  }
  const mins = all.map(t => t.h * 60 + t.m).sort((a, b) => a - b)
  if (all.length > MAX_TIMES || mins.some((x, i) => (i + 1 < mins.length ? mins[i + 1] : mins[0] + 1440) - x < MIN_GAP && mins.length > 1)) return null
  return mins.map(x => ({ h: Math.floor(x / 60), m: x % 60 }))
}

/** The next run on the demo clock, after now: the first of `times` on the first day the schedule runs on. */
const nextRun = (freq: string, day: string, times: Clock[], now: Date): Instant =>
  nextLocalRunOf(times.map(t => ({ hour: t.h, minute: t.m })), now, d => {
    if (freq === 'Monthly') return day === 'last day' ? d.date === d.lastDate : d.date === parseInt(day, 10)
    return freq === 'Weekly' ? WEEKDAYS[(d.weekday + 6) % 7] === day : day !== 'Weekdays' || (d.weekday > 0 && d.weekday < 6)
  })

/** 1 to "1st", 22 to "22nd". */
const ordinalOf = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10 > 3 ? 0 : n % 10]}`

/** A name from a request's first words, with the person's own capitals (product and tool names stay as typed). */
const shortName = (clause: string, fallback: string) => {
  const words = clause.replace(/[.?!]+$/, '').split(/\s+/).filter(Boolean).slice(0, 4)
  return words.length ? cap1(words.join(' ')) : fallback
}

/** The schedule and time phrases in a request, wherever they are, so what's left names the routine. */
const NOT_THE_NAME = [
  /^\s*(?:(?:can|could|would|will)\s+you\s+)?(?:please\s+)?(?:remind\s+me\s+(?:to\s+)?)?/i,
  // "on the 1st of every month", "on the last day": the day of the month goes with the schedule.
  /\b(?:on\s+)?the\s+(?:\d{1,2}(?:st|nd|rd|th)|last\s+day)\b(?:\s+of\s+(?:the|every|each)\s+month)?/gi,
  // "every Monday morning": the part of the day goes with the schedule.
  new RegExp(`\\b(?:on\\s+)?(?:(?:every|each)\\s+${DAY_WORD}|daily|weekly|monthly(?=\\s+on\\s+the\\b)|weekdays?|(?:mon|tues|wednes|thurs|fri|satur|sun)days?)\\b(?:\\s+(?:in\\s+the\\s+)?${PART_OF_DAY}\\b)?`, 'gi'),
  /\b(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)(?![a-z])(?:\s*(?:o['\u2019]clock|sharp)\b)?/gi,
  /\bat\s+\d{1,2}(?::\d{2})?\b(?:\s*(?:o['\u2019]clock|sharp)\b)?/gi,
  /\b(?:at\s+)?(?:noon|midnight)\b(?:\s*sharp\b)?/gi,
  // "at 8am and 2pm": the times after the first go with it.
  new RegExp(`(?:\\s*(?:,|and|&)\\s*(?:at\\s+)?${CHAINED_TIME})+`, 'gi'),
  /\bin the (?:morning|afternoon|evening)\b/gi,
  /\bplease\b/gi,
]
const nameOf = (q: string) => {
  // A name is a few words: past 500 characters is never needed, and keeps the trims below quick on a long paste.
  let rest = q.slice(0, 500)
  for (const re of NOT_THE_NAME) rest = rest.replace(re, ' ')
  rest = rest.replace(/\s+/g, ' ').replace(/^[\s,;:.-]+|[\s,;:.?!-]+$/g, '').replace(/^(?:and|to|then)\s+/i, '')
  return shortName(rest, 'New routine')
}

/** The weekdays a schedule names, in week order: only those after "every" or "each" ("every Monday at 9 send the Friday numbers" runs on Monday). */
const namedWeekdays = (q: string): string[] => {
  const named = [...q.matchAll(SCHEDULE_DAYS)].map(x => x[0]).join(' ')
  return WEEKDAYS.filter(d => new RegExp(`\\b${d}s?\\b`, 'i').test(named))
}
/** "monthly on the ..." or "every month": a monthly schedule. A bare "monthly" ("send the monthly report") is not. */
const MONTHLY = /\b(?:monthly(?=\s+on\s+the\b)|(?:every|each)\s+month)\b/i
/** The day of the month a monthly request names ("5th", "last day"), 'bad' when it names none, two or one the product refuses (29 to 31), null when it isn't monthly. */
const monthlyOf = (q: string): string | 'bad' | null => {
  if (!MONTHLY.test(q)) return null
  const dom = /\bthe\s+(\d{1,2})(?:st|nd|rd|th)\b/i.exec(q)
  const last = /\bthe\s+last\s+day\b/i.test(q)
  if (last === (dom !== null)) return 'bad'
  if (dom !== null && (Number(dom[1]) < 1 || Number(dom[1]) > 28)) return 'bad'
  return last ? 'last day' : ordinalOf(Number(dom![1]))
}

/** A routine from a request, or null when it doesn't say the day and time clearly enough: the agent asks for them. */
export function routineFromRequest(q: string, id: string, now: Date): RoutineCard | null {
  const script = chatScript.scripted.find(x => x.match.startsWith('every|'))! as unknown as { example: { ask: string; routine: { name: string; freq: string; day: string; time: string } }; reply: { type: string; note?: string }[] }
  const note = script.reply.find(x => x.type === 'routine')?.note
  if (!note) throw new Error('chat-script.json: the routine reply has no routine part with a note.')
  let name: string, freq: string, day: string, at: Clock[] | null
  if (q.trim().toLowerCase() === script.example.ask.toLowerCase()) {
    let time: string
    ;({ name, freq, day, time } = script.example.routine)
    const t = clockTimeOf('the example routine in chat-script.json', time)
    at = [{ h: t.hour, m: t.minute }]
  } else {
    const weekdays = namedWeekdays(q)
    const weekday = weekdays[0]
    // "every Tuesday and Thursday": a routine runs on one day of the week, so the agent asks rather than pick one.
    if (weekdays.length > 1) return null
    // A day of the month, unless the request names a weekday to run on ("every Monday ... the monthly report" is weekly).
    const month = weekday === undefined ? monthlyOf(q) : null
    if (month !== null) {
      // "on the 5th of every month", "monthly on the last day": the day of the month, 1 to 28 or the last; the agent asks for any other.
      if (month === 'bad') return null
      freq = 'Monthly'
      day = month
    } else if (/\bweekdays?\b/i.test(q)) { freq = 'Daily'; day = 'Weekdays' }
    else if (weekday) { freq = 'Weekly'; day = weekday }
    else if (/\b(daily|every day|each day|every (morning|evening|night|afternoon)|each (morning|evening|night|afternoon))\b/i.test(q)) { freq = 'Daily'; day = 'Every day' }
    // "Weekly" with no day: the agent asks rather than picking Monday.
    else return null
    at = timesIn(q)
    name = nameOf(q)
  }
  if (!at) return null
  const [first] = at
  return { id, name, freq, day, time: { hour: first.h, minute: first.m }, ...(at.length > 1 ? { times: at.map(t => ({ hour: t.h, minute: t.m })) } : {}), next: nextRun(freq, day, at, now), note, what: q }
}

// A routine is made only from a request (not a question) with a schedule and a time. "How much did we refund each customer
// last week?" is a plain question; "Remind me every Friday" gets asked for a time and makes nothing yet. A polite request
// ("Can you email me daily at 9am?") is a request, question mark or not.
const QUESTION_WORD = /^(how|what|which|why|when|where|who|whom|whose|is|are|was|were|do|does|did|can|could|should|would|will|has|have|had|any)\b/i
const POLITE = /^(?:(?:can|could|would|will)\s+you\b|please\b)/i
/** A polite opener that asks to be told something is a question, schedule words or not ("Can you explain how routines run every morning?"). */
const ASKS_TO_BE_TOLD = /^(?:(?:can|could|would|will)\s+you\s+)?(?:please\s+)?(?:explain|tell\s+me\s+why|show\s+me\s+how)\b/i
const SCHEDULE = new RegExp(`\\b${SCHEDULE_PHRASE}\\b`, 'i')
/** A request, not a question: no question mark and no question word first, unless it opens with "can you" or "please". */
const isRequest = (q: string) => !ASKS_TO_BE_TOLD.test(q.trim()) && (POLITE.test(q.trim()) || (!q.includes('?') && !QUESTION_WORD.test(q.trim())))
export const isScheduleRequest = (q: string) => isRequest(q) && SCHEDULE.test(q)
const ASK_FOR_TIME = 'What time should it run? Tell me the day and the time, like "every Friday at 9\u00a0AM", and I\'ll set it up.'
const ASK_FOR_DAY_OF_MONTH = 'Which day of the month should it run? It can be any day from 1 to 28, or the last day. Tell me the day and the time, like "on the 1st at 9\u00a0AM", and I\'ll set it up.'
const ASK_FOR_TIMES = 'A routine can run up to 6 times a day, at least an hour apart. Tell me the times, like "every day at 8\u00a0AM and 2\u00a0PM", and I\'ll set it up.'
/** What the agent asks when a schedule makes no routine: for a day of the month it can't use, for a list of times it can't use, or for the time. */
export const askFor = (q: string): string => {
  if (namedWeekdays(q).length === 0 && monthlyOf(q) === 'bad') return ASK_FOR_DAY_OF_MONTH
  if (timeAt(q) !== null && timesIn(q) === null) return ASK_FOR_TIMES
  return ASK_FOR_TIME
}

function skillFromRequest(q: string, tools: ToolsData): SkillCard {
  const mode = (chatScript.scripted.find(x => x.match.endsWith('skill'))! as unknown as { reply: { type: string; mode?: string }[] }).reply.find(x => x.type === 'skill')?.mode
  if (!mode) throw new Error('chat-script.json: the skill reply has no skill part with a mode.')
  // A skill's name and description are a few words: past 500 characters is never needed, and keeps the trim below quick on a long paste.
  const m = /\bskill\b\s*(?:that|to|which|for|who)?\s*(.*)$/i.exec(q.slice(0, 500))
  // "Can you build a skill?" names nothing after the word: the description is the request itself, never a lone ".".
  const rest = (m?.[1] ?? '').replace(/[\s.?!]+$/, '').trim()
  const desc = rest ? cap1(`${rest}.`) : q
  const toolNames = Object.values(tools.details).map(d => d.name).filter(n => new RegExp(`\\b${n}\\b`, 'i').test(q))
  return {
    name: shortName(rest, 'New skill'),
    desc,
    tools: toolNames.length ? toolNames.join(' · ') : 'Shopify',
    mode,
  }
}

// ---------- a formatted answer (code block, wide table, list, quote, link) ----------

/** Asked to be asked something ("ask me before you post"), the agent asks a question: an open one the person answers in the thread or on Approvals. */
const QUESTION_ASK = /\bask me\b/i
/** "Ask me a few questions": the card of several questions (actions.json `chatQuestions`). */
const QUESTIONS_ASK = /\bask me (?:a few|some|several|\d+) questions\b/i
const QUESTION_LEAD = 'Before I go ahead, I have one question for you.'
const QUESTIONS_LEAD = 'Before I build the plan, I have a few questions for you.'

/** Asked for a query or formula, the agent answers in markdown: the one sample answer with a code block and a wide table. */
const QUERY_ASK = /\b(sql|query|formula)\b/i
const QUERY_ANSWER = [
  "Here's the query I ran on **Shopify** for last week (Nov 7 to 13), grouped by SKU:",
  '',
  '```sql',
  'SELECT sku, product, SUM(quantity) AS units, SUM(total_price) AS sales, COUNT(refund_id) AS refunds',
  'FROM orders',
  "WHERE created_at BETWEEN '2026-11-07' AND '2026-11-13'",
  'GROUP BY sku, product',
  'ORDER BY units DESC;',
  '```',
  '',
  '### Last week by SKU',
  '',
  '| SKU | Product | Units | Sales | Average order | Refunds | Channel | Best day |',
  '|---|---|---|---|---|---|---|---|',
  '| CB-750-OL | Cairn Insulated Bottle, Olive | 126 | $3,150 | $25.00 | 2 | Shopify | Thu, Nov 12 |',
  '| SF-M-BLK | Summit Fleece, Black, M | 94 | $7,990 | $85.00 | 3 | Shopify | Sat, Nov 7 |',
  '| TS-L-NAV | Trail Shell Jacket, Navy, L | 71 | $16,898 | $238.00 | 4 | Shopify | Sun, Nov 8 |',
  '',
  '- **Cairn Insulated Bottle** sold the most units.',
  '- Refunds were `14` in total, about the same as the week before.',
  '1. Copy the query to run it again.',
  '2. Open [Shopify](#/tools/shopify) to see the orders.',
  '',
  "> These are Shopify orders only. [Amazon orders](https://orders.example.test/) aren't in this query.",
].join('\n')

/** Asked for a dashboard, the agent saves one with its numbers as a sheet and a picture (demo-files.ts): the side panel opens on the page. */
const SAVED_FILES_ASK = /\bdashboard\b/i
const SAVED_FILES_ANSWER = "I made this week's numbers into a dashboard, with the daily figures as a sheet and refunds by product as a picture."
/** Asked for every format, the agent saves the week's numbers as a workbook, a PDF, Markdown, JSON and a text log (demo-files.ts). */
const EVERY_FORMAT_ASK = /\bevery format\b/i
const EVERY_FORMAT_FILES: ReadonlySet<string> = new Set(['weekly-numbers.xlsx', 'weekly-summary.pdf', 'weekly-notes.md', 'weekly-numbers.json', 'sync-log.txt'])
/** Kept from a routine's report, so no answer of a task saves it. */
const REPORT_CHART = 'Revenue by day.chart.md'
const EVERY_FORMAT_ANSWER = "I saved this week's numbers in every format: a workbook, a PDF summary, notes in Markdown, the figures as JSON and the sync log."
/** Asked for slides, the agent saves a deck (demo-files.ts): its card gets the preview ready, then opens it in the side panel. */
const SLIDES_ASK = /\b(slides|slide deck|deck)\b/i
const SLIDES_FILE = 'weekly-numbers.pptx'
const SLIDES_ANSWER = "I made this week's numbers into a six-slide deck: the headlines, orders and refunds by day, the top products and next week's plan."
/** Asked for a page that uses a CDN, the agent saves one whose chart library comes from a CDN the preview lists (it draws) and whose logo comes from the store's site (blocked, so the panel says so). */
const OUTSIDE_PAGE_ASK = /\bcdn\b/i
const OUTSIDE_PAGE = 'refunds-chart.html'
const OUTSIDE_PAGE_ANSWER = 'I made the refund requests page. Its chart comes from a library on a CDN; the table under it has the same numbers.'

/**
 * Asked for product shots, the agent has a connected image and video tool (the invented Brightframe, connected by its
 * address) make a picture and a short clip, and Inhouse saves what the tool hands back (demo-files.ts): the answer shows
 * the picture and plays the clip in place, and gives the project's own link in that tool, which the chat draws as a tool
 * link with its host (the server's stamp, `toolLinks`). The link ends its line, so nothing touches it.
 */
// Built-in image making: four prints, one of which doesn't come, or ten; the one the person asks for again; and two
// made for a page (the call says so), which the answer works on after they have come: the chat shows the page, not them.
// Asked for the best eight, it makes fourteen in three calls (one doesn't come) and chooses eight: the rest are drafts.
const IMAGES_ASK = /\briviera prints?\b/i
const IMAGES_PAGE_ASK = /\bon a page\b/i
const IMAGES_BEST_ASK = /\bbest (eight|8)\b/i
const IMAGES_PAGE = 'weekly-numbers-dashboard.html'
const IMAGE_AGAIN_ASK = /^Try the image "[^"]+" again/
export const IMAGES_STEPS: readonly string[] = ['Skill', 'mcp__inhouse__make_image']
export const IMAGES_ANSWER = { some: 'Here are three of the four Riviera prints. The third took too long, so you can ask for it again.', all: 'Here are ten Riviera prints, all bold cut paper with no text.', again: "Here's that print again.", page: "I put two Riviera prints at the top of this week's numbers page.", best: "Here are the eight best Riviera prints, in the order I'd hang them." } as const
const MEDIA_ASK = /\bproduct shots?\b/i
export const MEDIA_FILES: ReadonlySet<string> = new Set(['brightframe-81f17b6dcb.png', 'brightframe-455835fc45.mp4', 'brightframe-c05b82409c.webm'])
export const MEDIA_TOOL_LINK = 'https://app.brightframe.example/projects/bf_7Hq2Lm4Rt9'
export const MEDIA_ANSWER = [
  'I had Brightframe make a product shot of the Trail Shell Jacket and a six-second clip of its three colours. ' +
    "They're saved below: the picture as brightframe-81f17b6dcb.png and the clip as brightframe-455835fc45.mp4 and brightframe-c05b82409c.webm.",
  '',
  `The project in Brightframe: [Trail Shell Jacket launch](${MEDIA_TOOL_LINK})`,
].join('\n')
/** The steps of the product shots: the tool's generate call, then its wait for the job (a connection by address keeps the plain words). */
export const MEDIA_STEPS: readonly string[] = ['ToolSearch', 'mcp__apps__brightframe_generate', 'mcp__apps__brightframe_jobs_wait']

/** A change the demo's person always allows (its seeded Add stock permission): it goes out with no card. */
const ALLOWED_STOCK_ASK = /\badd 40 units\b.*\bitem 8012\b/i

/**
 * Asked for a launch video, the agent starts a longer render in Brightframe and waits for it once; it isn't done, so the
 * agent sets a check-back (the product's check_back tool) and says when it'll look again. About 2 minutes later the chat
 * opens again by itself, with nothing shown for that turn, and its answer reads the job once and shows the finished clip.
 */
const CHECK_BACK_ASK = /\blaunch video\b/i
export const CHECK_BACK_MS = 2 * 60_000
export const CHECK_BACK_FILES: ReadonlySet<string> = new Set(['brightframe-455835fc45.mp4', 'brightframe-c05b82409c.webm'])
export const CHECK_BACK_STEPS: readonly string[] = [...MEDIA_STEPS, 'mcp__inhouse__check_back']
export const CHECK_BACK_FIRST = "Brightframe is making the Trail Shell Jacket's launch video. It isn't done yet, so I'll look again in about 2 minutes."
export const CHECK_BACK_STEPS_AFTER: readonly string[] = ['mcp__apps__brightframe_job_status']
export const CHECK_BACK_RESULT = [
  "The launch video is ready: Brightframe's clip of the Trail Shell Jacket in its three colours is saved below as " +
    'brightframe-455835fc45.mp4 and brightframe-c05b82409c.webm.',
  '',
  `The project in Brightframe: [Trail Shell Jacket launch](${MEDIA_TOOL_LINK})`,
].join('\n')
/** The check-back turn's own text, in the demo's words (the server's are server/prompt/check-back.ts): the chat never shows it. */
const CHECK_BACK_NOTE = 'An automatic note from Inhouse: this is check-back 1 of 3, which you set 2 minutes ago. Your note: "Brightframe job bf_job_4Kp8Wq2Zs6, the launch video; read it with job_status."'

/** Asked for a diagram or flowchart, the agent answers with a Mermaid diagram: the one sample answer that has a ```mermaid fence. */
const DIAGRAM_ASK = /\b(diagram|flowchart)\b/i
export const DIAGRAM_ANSWER = [
  "Here's how a refund request moves through the team:",
  '',
  '```mermaid',
  'flowchart LR',
  '  A[Customer asks for a refund] --> B{Order under 30 days old}',
  '  B -->|Yes| C[Approve in Shopify]',
  '  B -->|No| D[Ask the team]',
  '  C --> E[Send the refund email]',
  '  D --> E',
  '```',
  '',
  'Most refunds take the top path.',
].join('\n')

/**
 * Asked for a chart, the agent draws it in the answer as chart blocks (shared/chart-block.ts): bars with a line on the
 * same axis, then a donut. No file: the prompt says a file is only for something to keep or send.
 */
const CHART_ASK = /\bcharts?\b/i
/** The chart turn's word about its own code, just before its script runs. */
export const CHART_CODE_NOTE = 'Plain JS, no type annotations.'
export const CHART_ANSWER = [
  "Here's revenue by channel for the last six weeks:",
  '',
  '```chart',
  'type: bar',
  'title: Revenue grew 43% in six weeks, and Shopify grew fastest',
  'subtitle: All channels by week, with Shopify on its own',
  'unit: USD',
  'source: Shopify, Amazon and wholesale orders, weeks 40 to 45',
  'line: Shopify',
  'week,All channels,Shopify',
  'W40,18200,9100',
  'W41,19400,9800',
  'W42,17800,9400',
  'W43,21300,11200',
  'W44,23900,12600',
  'W45,26100,14300',
  '```',
  '',
  'And the split for the latest week:',
  '',
  '```donut',
  "title: Shopify brought in 55% of week 45's revenue",
  'unit: USD',
  'source: Shopify, Amazon and wholesale orders, week 45',
  'channel,revenue',
  'Shopify,14300',
  'Amazon,7200',
  'Wholesale,3100',
  'Other,1500',
  '```',
  '',
  'Wholesale held steady.',
].join('\n')

/**
 * Asked for a long legend, the agent draws a line chart with eight long series names, so the legend fills its row and
 * keeps the rest behind "+N more".
 */
const LONG_LEGEND_ASK = /\blong (?:legend|series names)\b/i
export const LONG_LEGEND_ANSWER = [
  'Here are eight product lines over the last four weeks:',
  '',
  '```chart',
  'type: line',
  'title: Every product line grew, led by the Trail Shell Jacket',
  'unit: orders',
  'source: Shopify, Nov 16 to Dec 7',
  'week,Organic cotton crew-neck tee in every size,Insulated steel bottle 750 ml every finish,Trail Shell jacket every colour and size,Ridge fleece pullover unisex every size,Summit beanie one size every colour,Camp mug enamel 350 ml set of two,Cairn daypack 22 litres forest green,Harbor tote bag heavy canvas natural',
  'Nov 16,120,96,84,72,60,54,48,42',
  'Nov 23,132,104,91,78,66,59,52,45',
  'Nov 30,141,110,98,84,70,63,55,49',
  'Dec 7,156,119,108,90,75,68,59,53',
  '```',
  '',
  'The jacket leads with the strongest growth.',
].join('\n')

/**
 * Asked for a chart in Mermaid, the agent answers the way it did before chart blocks: a Mermaid bar and line chart, then
 * a pie. The prompt no longer offers these types, but old answers holding them still draw, so the diagram E2E specs use
 * this answer to check they draw in the brand's chart colours.
 */
const MERMAID_CHART_ASK = /\bchart\b.*\bin mermaid\b/i
export const MERMAID_CHART_ANSWER = [
  "Here's revenue by channel for the last six weeks:",
  '',
  '```mermaid',
  'xychart-beta',
  '  title "Weekly revenue (USD)"',
  '  x-axis [W40, W41, W42, W43, W44, W45]',
  '  y-axis "Revenue" 0 --> 30000',
  '  bar [18200, 19400, 17800, 21300, 23900, 26100]',
  '  line [9100, 9800, 9400, 11200, 12600, 14300]',
  '```',
  '',
  'Bars are all channels; the line is Shopify on its own. And the split for the latest week:',
  '',
  '```mermaid',
  'pie title Week 45 by channel',
  '  "Shopify" : 14300',
  '  "Amazon" : 7200',
  '  "Wholesale" : 3100',
  '  "Hero image (front) ads" : 1500',
  '```',
  '',
  'Shopify grew fastest; wholesale held steady.',
].join('\n')

/**
 * Asked for one of each chart type, the agent draws a chart block of every type (shared/chart-block.ts): the line chart in
 * a note before its tool step (a chart written before a step draws like one in the answer), then area, stacked bars with
 * a line on the same axis, sideways bars, a donut and a funnel, and one block it can't read (the failed card).
 */
const CHART_TYPES_ASK = /\bone of each chart type\b/i
export const CHART_TYPES_NOTE = [
  'First, daily orders for the last week:',
  '',
  '```chart',
  'type: line',
  'title: Web orders dipped midweek and recovered by Sunday',
  'unit: orders',
  'source: Shopify, Dec 7 to Dec 13',
  'day,Web,App',
  '2026-12-07,132,78',
  '2026-12-08,126,81',
  '2026-12-09,104,79',
  '2026-12-10,98,84',
  '2026-12-11,117,86',
  '2026-12-12,129,88',
  '2026-12-13,141,90',
  '```',
].join('\n')
export const CHART_TYPES_ANSWER = [
  "Here's one of each type with your recent numbers. The line chart of daily orders is in my steps above.",
  '',
  '```area',
  'title: Returning customers grew every month this autumn',
  'unit: %',
  'source: Shopify, Aug to Nov',
  'month,Returning share',
  '2026-08,21.5',
  '2026-09,23.8',
  '2026-10,26.1',
  '2026-11,29.4',
  '```',
  '',
  '```chart',
  'type: bar',
  'title: Orders fell 18% after Nov 28',
  'subtitle: Web and app orders by week, with the 3-week average',
  'unit: orders',
  'source: Shopify, Nov 2 to Dec 13',
  'stacked: true',
  'colors: Web=blue, App=orange',
  'line: 3-week average',
  'week,Web,App,3-week average',
  'Nov 2,820,410,1190',
  'Nov 9,860,430,1243',
  'Nov 16,910,450,1293',
  'Nov 23,980,470,1370',
  'Nov 30,790,390,1300',
  'Dec 7,760,380,1227',
  '```',
  '',
  '```chart',
  'type: bar',
  'horizontal: true',
  'title: The Trail Shell Jacket sold the most in November',
  'unit: USD',
  'source: Shopify, Nov 1 to Nov 30',
  'product,Revenue',
  'Trail Shell Jacket,18400',
  'Cairn Insulated Bottle,12650',
  'Ridge Fleece,9900',
  'Summit Beanie,4300',
  'Camp Mug,2150',
  '```',
  '',
  '```donut',
  'title: Shopify brought in more than half of November revenue',
  'unit: USD',
  'source: Shopify and Amazon, Nov 1 to Nov 30',
  'channel,revenue',
  'Shopify,26100',
  'Amazon,12800',
  'Wholesale,5400',
  'Other,1900',
  '```',
  '',
  '```chart',
  'type: funnel',
  'title: One visitor in 40 bought something last week',
  'source: Shopify, Dec 7 to Dec 13',
  'step,visitors',
  'Visited the store,48000',
  'Viewed a product,19200',
  'Added to cart,4100',
  'Started checkout,2300',
  'Paid,1200',
  '```',
  '',
  'And one I wrote wrong on purpose, so you can see what a chart that can\'t be read looks like:',
  '',
  '```chart',
  'type: bar',
  'title: Refunds by reason',
  'reason,refunds',
  'Too small,42',
  'Damaged,n/a',
  '```',
].join('\n')

/**
 * One small diagram of each type the chat draws (shared/diagram-types.ts), in that order: e2e/diagram-types.spec.ts
 * checks every one draws in a real browser, which is what lets the prompt name it and keeps old answers drawing.
 */
export const DIAGRAM_SAMPLES: Readonly<Record<DrawnDiagramType, string>> = {
  'xychart-beta': 'xychart-beta\n  title "Orders per day"\n  x-axis [Mon, Tue, Wed, Thu, Fri]\n  y-axis "Orders" 0 --> 40\n  bar [12, 18, 9, 22, 30]\n  line [10, 15, 12, 20, 28]',
  pie: 'pie title Returns by reason\n  "Too small" : 42\n  "Damaged" : 18\n  "Changed mind" : 25\n  "Other" : 15',
  quadrantChart: 'quadrantChart\n  title Products by margin and sales\n  x-axis Low sales --> High sales\n  y-axis Low margin --> High margin\n  quadrant-1 Stars\n  quadrant-2 Niche\n  quadrant-3 Review\n  quadrant-4 Volume\n  Bottle: [0.8, 0.4]\n  Fleece: [0.5, 0.7]\n  Shell: [0.3, 0.8]',
  flowchart: 'flowchart LR\n  A["Hero image (front)"] --> B{Approved?}\n  B -->|Yes| C[Product page]\n  B -->|No| D[Reshoot]',
  sequenceDiagram: 'sequenceDiagram\n  participant C as Customer\n  participant T as Team\n  C->>T: Asks for a refund\n  T-->>C: Sends a return label',
  'stateDiagram-v2': 'stateDiagram-v2\n  [*] --> Asked\n  Asked --> Approved\n  Asked --> Declined\n  Approved --> Refunded\n  Refunded --> [*]',
  erDiagram: 'erDiagram\n  ORDER ||--|{ LINE : has\n  PRODUCT ||--o{ LINE : "sold in"',
  gantt: 'gantt\n  title Spring launch\n  dateFormat YYYY-MM-DD\n  section Make\n  Samples :a1, 2026-01-05, 10d\n  Photos :after a1, 5d\n  section Sell\n  Launch :2026-01-25, 3d',
  timeline: 'timeline\n  title Our year\n  January : New range\n  April : Wholesale opens\n  November : Black Friday',
  journey: 'journey\n  title A first order\n  section Find\n    Sees an ad: 4: Customer\n  section Buy\n    Checks out: 3: Customer\n    Gets the parcel: 5: Customer',
}
const DIAGRAM_TYPES_ASK = /\bone of each diagram type\b/i
export const DIAGRAM_TYPES_ANSWER = [
  'One of each diagram type I can draw:',
  ...DRAWN_DIAGRAM_TYPES.flatMap(type => ['', `**${type}**`, '', '```mermaid', DIAGRAM_SAMPLES[type], '```']),
].join('\n')

/**
 * Asked for a diagram with links, the agent answers with diagrams that try what an untrusted answer could: their own config
 * turning on HTML labels and setting theme CSS with addresses, a linked node, and a style with a same-origin address. The
 * E2E test checks the figures come out clean (no link, image, HTML, script or address) with the linked node still drawn.
 */
const HOSTILE_DIAGRAM_ASK = /\bdiagram\b.*\blinks?\b/i
const HOSTILE_DIAGRAM_ANSWER = [
  'Here are the refund steps, with a link to the policy:',
  '',
  '```mermaid',
  '%%{init: {"htmlLabels": true, "flowchart": {"htmlLabels": true}, "arrowMarkerAbsolute": true}}%%',
  'flowchart LR',
  '  A[Customer asks for a refund] --> B[Refund policy]',
  '  click B href "https://help.example.test/refunds" "Open the refund policy"',
  '```',
  '',
  'And where a request can stop:',
  '',
  '```mermaid',
  '---',
  'config:',
  '  htmlLabels: true',
  '  themeCSS: ".statediagram-state rect { background-image: image-set(\\"/hostile-image-set\\" 1x) }"',
  '---',
  'stateDiagram-v2',
  '  [*] --> Asked',
  '  Asked --> Refunded',
  '  classDef hostile background-image:url(/hostile-classdef)',
  '  class Refunded hostile',
  '```',
].join('\n')

/** Asked for the diagrams that load images, the agent answers with FETCH_ATTACK_SAMPLES (shared/diagram-types.ts), one fence each. */
const FETCH_ATTACK_ASK = /\bdiagrams that load images\b/i
export const FETCH_ATTACK_ANSWER = [
  'Diagrams that try to load images:',
  ...FETCH_ATTACK_SAMPLES.flatMap(source => ['', '```mermaid', source, '```']),
].join('\n')

/**
 * Asked for a rough diagram, the agent answers with a Mermaid fence Mermaid can't parse (an arrow with nothing after it).
 * The E2E test checks the card says it couldn't draw it and shows the source instead.
 */
const BROKEN_DIAGRAM_ASK = /\brough diagram\b/i
export const BROKEN_DIAGRAM_ANSWER = [
  "Here's a rough sketch of the returns queue:",
  '',
  '```mermaid',
  'flowchart LR',
  '  A[Return arrives] -->',
  '  B[Check the item] --> -->',
  '```',
].join('\n')

/** A seeded turn's own answer when the question is one a chat already asked: this chat's first, then any chat's. */
export function seeded(h: ScriptHost, q: string, chatId: string): Script | null {
  const want = norm(q)
  const order = [...h.k.chats.filter(c => c.id === chatId), ...h.k.chats.filter(c => c.id !== chatId)]
  for (const c of order) {
    for (let t = 0; t < c.turns.length; t++) {
      const turn = c.turns[t]
      if (turn.role !== 'user' || norm(turn.text) !== want) continue
      const answers: Extract<SeedTurn, { role: 'agent' }>[] = []
      for (let j = t + 1; j < c.turns.length; j++) {
        const a = c.turns[j]
        if (a.role === 'user') break
        answers.push(a)
      }
      if (!answers.length) continue
      const fb = chatScript.fallback
      return { thinking: fb.thinking, delayMs: fb.delayMs, trace: h.k.traceKey(answers[0].trace), parts: answers.flatMap(a => a.parts) }
    }
  }
  return null
}

/** Asked for a web lookup or URL check: respects Settings > Web access (`t:websearch`, `t:webfetch_on`, `t:webfetch`). */
const WEB_ASK = /\b(?:search\b.*\bweb|web search|look up online|competitor prices?)\b/i
const URL_ASK = /https?:\/\/([a-z0-9.-]+)/i
const LONG_TASK_ASK = /\b(full catalog|deep (?:research|audit|analysis)|audit (?:all|every)|across every sku)\b/i

/** The sites a search reads when any public website is allowed (the demo's invented competitors). */
const OPEN_SITES = ['trailgear.example.test', 'peaksupply.example.test']
/** What the demo's web search returns (the agent may give these addresses as sources), on the same invented sites. */
export const SEARCH_SOURCES: readonly { title: string; url: string }[] = [
  { title: 'Trailgear insulated bottles', url: 'https://trailgear.example.test/bottles/insulated-750' },
  { title: 'Peak Supply 750ml bottles', url: 'https://peaksupply.example.test/insulated' },
]
/** A host a person could mean by "a public website": a name with a dot, never an address or a local name. */
const isPublicHost = (host: string) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) && !/^\d+(\.\d+)+$/.test(host) && !/\.(local|internal|localhost)$/.test(host)

/**
 * Asked to stop the store check reading a tool, or to read it again ("Stop the store check reading Stripe"), the agent
 * switches it as the product's routine_update does with its tools off or on lists: an Admin's ask changes the brand's
 * setting (the check's Reads list in Routines shows it, and the check leaves the tool out from its next run), a Member's is refused in plain
 * words. Shopify is always read, so it is never a tool to switch. Null when `q` isn't such an ask or names no tool.
 */
const CHECK_ASK = /\b(?:store|morning) check\b/i
const CHECK_OFF_ASK = /\b(?:stop|skip|leave out|leaves out|turn off|switch off|without)\b/i
const CHECK_ON_ASK = /\b(?:again|turn on|switch on|start reading|include)\b/i
/** A question about the check ("Why did the store check run without Klaviyo?") asks, it doesn't switch anything. */
const CHECK_QUESTION = /^\s*(?:why|what|when|how|did|does|is|was|were|which|who|do (?:i|we|you|it|they)\b)\b/i
export const CHECK_TOOLS_STEPS: readonly string[] = ['mcp__inhouse__routine_list', 'mcp__inhouse__routine_update']
export const CHECK_TOOLS_MEMBER = "Only an admin can choose which tools the store check reads, so I haven't changed it. An admin can switch it in a task or on the store check's page in Routines."
export function checkToolsScript(h: Pick<ScriptHost, 'demo' | 'state' | 'setSetting'>, q: string): Script | null {
  if (!CHECK_ASK.test(q) || CHECK_QUESTION.test(q)) return null
  const named = CHECK_OFF_TOOLS.filter(t => new RegExp(`\\b${CHECK_TOOL_NAMES[t]}\\b`, 'i').test(q))
  const off = CHECK_OFF_ASK.test(q) ? true : CHECK_ON_ASK.test(q) ? false : null
  if (named.length === 0 || off === null) return null
  const base = { thinking: [...CHECK_TOOLS_STEPS], delayMs: 1700, trace: 'generic' as const }
  if (h.demo.viewAs === 'member') return { ...base, parts: [{ type: 'text', text: CHECK_TOOLS_MEMBER }] }
  const now = checkToolsOff(h.state.settings[CHECK_OFF_SETTING])
  const next = CHECK_OFF_TOOLS.filter(t => (named.includes(t) ? off : now.includes(t)))
  const words = next.length === 0
    ? 'Done. From its next run the store check reads every connected tool.'
    : `Done. From its next run the store check leaves out ${listNames(next.map(t => CHECK_TOOL_NAMES[t]))} and reads your other connected tools.`
  return {
    ...base,
    parts: [{ type: 'text', text: `${words} Chats and other routines still use every tool, and Shopify is always read.` }],
    after: () => { void h.setSetting(CHECK_OFF_SETTING, next.length === 0 ? null : next.join('\n')) },
  }
}

/** Asked to split the work: the agent starts three helpers (the chat's helper rows), one of which doesn't finish. */
const HELPERS_ASK = /\b(?:helpers|in parallel)\b/i
const helpersScript = (h: ScriptHost): Script => ({
  thinking: ['TodoWrite'],
  notes: [{ type: 'text', text: "I'll split this across three helpers: the refund reasons, your Klaviyo flows and the last 4 weeks of sales." }],
  delayMs: 1600,
  trace: h.k.traceKey('generic'),
  helpers: {
    list: [
      { name: 'Read refund reasons', work: 'reading' },
      { name: 'Pull Klaviyo flows', work: 'reading' },
      { name: 'Compare last 4 weeks', work: 'files' },
    ],
    beats: [
      { start: 0 }, { step: 0, tool: 'mcp__apps__orders_search' },
      { start: 1 }, { step: 1, tool: 'mcp__apps__klaviyo_get_flows' },
      { start: 2 }, { step: 2, tool: 'Bash' },
      { step: 0, tool: 'mcp__inhouse__history_search' },
      { end: 1, outcome: 'failed' },
      { step: 2, tool: 'Read' },
      { end: 0, outcome: 'done', summary: 'Refunds are mostly sizing, led by the Trail Shell Jacket in M and L.' },
      { step: 2, tool: 'Write' },
      { end: 2, outcome: 'done' },
    ],
  },
  parts: [{ type: 'text', text: "Refunds are up because of sizing. Over the last 4 weeks, 61% of refund requests named fit, up from 44% the 4 weeks before, and most were the Trail Shell Jacket in M and L. I couldn't read your Klaviyo flows, so I didn't check whether the post-purchase email shows the size guide.\n\nSuggested next step: add the size guide to the order confirmation and to the Trail Shell Jacket's page." }],
})

/** "Give me the link to order 4512", "share a link to that customer": a link to a record the person's tools hold. */
const LINK_ASK = /\b(?:give|share|send|paste|get)\b.{0,20}\b(?:link|url)\b.{0,30}\b(?:orders?|customers?|tickets?|invoices?)\b/i
/**
 * Inhouse checks every address in a chat answer, and one that carries something the tools returned (an order
 * number, an email) becomes `[link removed]`, its label kept. The demo shows the answer as the server leaves it.
 */
const linkRemovedScript = (h: ScriptHost): Script => ({
  thinking: ['mcp__apps__orders_search'],
  delayMs: 1200,
  trace: h.k.traceKey('generic'),
  parts: [{ type: 'text', text: `Order 4512 is Harbor & Pine's wholesale order, tagged Wholesale and waiting to be packed: Order 4512 in Shopify ${LINK_REMOVED}\n\nInhouse removes any link that carries something from your tools, like an order number, so open the order from Shopify > Orders instead.` }],
})

const webScript = (h: ScriptHost, q: string): Script | null => {
  const urlMatch = URL_ASK.exec(q)
  const webAsk = WEB_ASK.test(q)
  if (!urlMatch && !webAsk) return null
  const searchOn = webSearchOn(h.state.toggles['t:websearch'])
  const fetchOn = h.state.toggles['t:webfetch_on'] !== false
  // The product's own rule (webFetchMode): only the `open` mode is any public website; otherwise the Admins' list decides, and none is none.
  const open = webFetchMode(h.state.settings['t:webfetch_mode']) === 'open'
  const listed = (h.state.settings['t:webfetch'] ?? '')
    .split('\n')
    .map(x => x.trim().toLowerCase())
    .filter(Boolean)
  const allowed = open ? OPEN_SITES : listed

  if (urlMatch) {
    const host = urlMatch[1]!.toLowerCase()
    if (!fetchOn) {
      return {
        thinking: ['WebFetch'],
        delayMs: 800,
        trace: 'generic',
        parts: [{ type: 'text', text: "I can't open that page: opening websites is turned off. An admin can change that under Settings > Web access." }],
      }
    }
    if (open && !isPublicHost(host)) {
      return {
        thinking: ['WebFetch'],
        delayMs: 800,
        trace: 'generic',
        parts: [{ type: 'text', text: `${host} isn't a public website, so I can't open it.` }],
      }
    }
    if (!open && !allowed.includes(host)) {
      return {
        thinking: ['WebFetch'],
        delayMs: 800,
        trace: 'generic',
        parts: [{ type: 'text', text: `That website (${host}) isn't in Websites Inhouse may open under Settings > Web access, so I can't open it. An admin can add it there.` }],
      }
    }
    return {
      thinking: ['WebFetch'],
      delayMs: 1200,
      trace: h.k.traceKey('web-fetch'),
      parts: [
        {
          type: 'table',
          table: {
            title: `Notes from ${host}`,
            summary: '1 web page checked',
            icon: 'search',
            rows: [{ order: 'CB-750', age: '$34', why: `Checked ${urlMatch[0]} against our catalog price`, value: 'Aligned' }],
            sources: [`Web · ${host}`, 'Shopify · Products'],
          },
        },
        {
          type: 'text',
          text: `Checked [${host}](${urlMatch[0]}). Our Cairn Insulated Bottle ($34) sits right in line with their insulated 750ml listings.`,
        },
      ],
    }
  }

  if (!searchOn) {
    return {
      thinking: ['WebFetch'],
      delayMs: 800,
      trace: 'generic',
      parts: [{ type: 'text', text: "Search the web is turned off in Settings, so I can't search the web right now. Turn on Search the web under Settings > Web access and ask again." }],
    }
  }

  if (!fetchOn || allowed.length === 0) {
    const reason = !fetchOn ? 'opening websites is turned off' : 'no website is listed'
    return {
      thinking: ['WebSearch'],
      delayMs: 1200,
      trace: h.k.traceKey('web-search'),
      parts: [{
        type: 'text',
        // The search's own result addresses are the sources. Not on the web list, so the chat shows them as text.
        text: `Searched the web for 750ml insulated bottles. Search results show $32 to $38 against our $34 Cairn Insulated Bottle, and I skipped opening full pages because ${reason} in Settings > Web access.\n\nSources: ${SEARCH_SOURCES.map(s => `[${s.title}](${s.url})`).join(', ')}`,
      }],
    }
  }

  const links = allowed.slice(0, 3).map(host => `- [${host}](https://${host}/)`).join('\n')
  // A source the search returned on a site not on the list: given as a source, shown as its address in text.
  const unlisted = SEARCH_SOURCES.find(src => !allowed.includes(new URL(src.url).hostname))
  const searchSource = unlisted ? `\n\nAlso in the search results (not opened): [${unlisted.title}](${unlisted.url})` : ''
  return {
    thinking: ['WebSearch', 'WebFetch'],
    delayMs: 1600,
    trace: h.k.traceKey('web-lookup'),
    parts: [
      {
        type: 'table',
        table: {
          title: 'Competitor web check',
          summary: `${allowed.length} ${open ? '' : 'allowed '}${allowed.length === 1 ? 'website' : 'websites'} checked`,
          icon: 'search',
          rows: allowed.slice(0, 3).map((host, i) => ({
            order: `Web ${i + 1}`,
            age: i === 0 ? '$38' : '$32',
            why: `${host} insulated bottle listing vs our $34`,
            value: i === 0 ? '+$4' : '-$2',
          })),
          sources: [...allowed.slice(0, 3).map(host => `Web · ${host}`), 'Shopify · Products'],
        },
      },
      {
        type: 'text',
        text: `Checked ${open ? 'these websites' : 'the allowed websites'}:\n\n${links}${searchSource}\n\nOur $34 Cairn Insulated Bottle stays competitive without a discount.`,
      },
    ],
  }
}

/** The demo Library's sample price list (sample-data/library.json), which the scripted Library reply reads. */
export const SAMPLE_PRICE_LIST = 'u-price'

/**
 * A request for a file the person uploaded or keeps in the Library ("use the price list I uploaded"): it names an
 * upload or the Library, and a price list, file or sheet. Nothing else (a question about the Library page, an upload of
 * a photo) takes the scripted reply.
 */
export const isLibraryAsk = (q: string): boolean => /\b(?:uploaded|library)\b/i.test(q) && /\b(?:price[ -]?lists?|files?|sheets?)\b/i.test(q) && !HOW_TO_ASK.test(q)
/** A question about how the product works ("How do I delete a file from the Library?"), not a request to use a file. */
const HOW_TO_ASK = /\b(?:how\s+(?:do|can|could|should|would|to)|where\s+(?:do|can)|what\s+happens|can\s+i|is\s+there\s+a\s+way)\b.{0,40}\b(?:delete|remove|rename|upload|add|move|share|download|find|replace|organi[sz]e)\b/i

/** A request to delete a file from the Library ("delete the price list from the Library"), not a question about how to. */
export const isLibraryDeleteAsk = (q: string): boolean => /\b(?:delete|remove|bin|trash)\b/i.test(q) && /\blibrary\b/i.test(q) && !HOW_TO_ASK.test(q)
const DELETE_LEAD = "I found the price list in the Library. Confirm below and I'll delete it."
const DELETE_PRINTS_LEAD = "I found the prints in the Library. Confirm below and I'll delete them."

/**
 * Asked to delete a Library file, the agent finds it and asks with a delete card (the product's library_delete): the
 * sample price list while it is in the demo's Library. Once it isn't there (deleted, or a scenario with no data), the
 * words library_search finding nothing gets. Null when `q` isn't a delete ask, or in a scenario that has the file but
 * doesn't show the agent's questions (they live with the demo's actions, in Normal): an ordinary off-script ask there.
 * Asked for the prints this task made (`saved`: its files still in the Library), they are what the card lists: the last
 * three when the ask says three, else all of them.
 */
export function libraryDeleteScript(h: Pick<ScriptHost, 'demo' | 'state' | 'k'>, q: string, saved: readonly TurnFile[] = []): Script | null {
  const none = isNoData(h.demo.scenario)
  if (!isLibraryDeleteAsk(q) || (h.demo.scenario !== 'Normal' && !none)) return null
  const base = { thinking: ['mcp__inhouse__library_search'], delayMs: 900, trace: h.k.traceKey('generic') }
  const card = (lead: string, ids: readonly string[]): Script => ({ ...base, thinking: [...base.thinking, 'mcp__inhouse__library_delete'], parts: [{ type: 'text', text: lead }, { type: 'question', questionId: pendingDelete(ids) }] })
  const prints = /\bprints?\b/i.test(q) ? saved.filter(f => f.image !== undefined).map(f => f.fileId) : []
  if (!none && prints.length > 0) return card(DELETE_PRINTS_LEAD, /\bthree\b/i.test(q) ? prints.slice(-3) : prints)
  if (none || h.state.libraryDeleted[SAMPLE_PRICE_LIST]) return { ...base, parts: [{ type: 'text', text: "I couldn't find that file in the Library, so there's nothing to delete." }] }
  return card(DELETE_LEAD, [SAMPLE_PRICE_LIST])
}

/**
 * The scripted Library reply while the sample price list is in the demo's Library (not deleted, not a no-data scenario);
 * once it isn't, what the agent says when library_search finds nothing. Null when `q` isn't a Library ask.
 */
export function libraryScript(h: Pick<ScriptHost, 'demo' | 'state' | 'k'>, q: string, reply: () => Script | null): Script | null {
  if (!isLibraryAsk(q)) return null
  if (!isNoData(h.demo.scenario) && !h.state.libraryDeleted[SAMPLE_PRICE_LIST]) return reply()
  return {
    thinking: ['mcp__inhouse__library_search'],
    delayMs: 900,
    trace: h.k.traceKey('generic'),
    parts: [{ type: 'text', text: "I couldn't find that file in the Library. Attach it here, or upload it to the Library, and I'll read it." }],
  }
}

/**
 * A sample question's own answer (sample-answers.json), from the group the scenario has: day one's or the store's. Its
 * own file, read only here: this script loads with the first question, so the answers stay out of Today's first load.
 */
function sampleAnswer(q: string, group: 'firstDay' | 'store'): Script | null {
  const answers: Record<string, string> = sampleAnswers[group]
  const a = Object.hasOwn(answers, q.trim()) ? answers[q.trim()] : undefined
  if (a === undefined) return null
  const thinking = group === 'firstDay' ? ['mcp__inhouse__memory_search'] : ['mcp__inhouse__memory_search', 'mcp__apps__products_search']
  return { thinking, delayMs: chatScript.fallback.delayMs, trace: 'generic', parts: [{ type: 'text', text: a }] }
}

/** `quote`: what the question was sent with (Today's Ask Inhouse sends the card's facts as its quote). */
export function buildScript(h: ScriptHost, q: string, chatId: string, quote?: string, saved: readonly TurnFile[] = []): Script {
  const sc = chatScript.scripted
  const pick = (match: string) => {
    const e = sc.find(x => x.match === match)
    if (!e) throw new Error(`chat-script.json has no entry for ${match}`)
    return e
  }
  const fb = chatScript.fallback
  const text = (t: string): MessagePart => ({ type: 'text', text: t })

  // Nothing read yet: even a seeded question gets "I can't see your tools yet" (day one) or "still reading" (loading).
  if (isFirstDayScenario(h.demo.scenario)) {
    const sample = sampleAnswer(q, 'firstDay')
    if (sample) return sample
    return { thinking: fb.thinking, delayMs: fb.delayMs, parts: [text(chatScript.firstDay)], trace: h.k.traceKey(chatScript.firstDayTrace) }
  }
  if (h.demo.scenario === 'Loading') {
    return { thinking: fb.thinking, delayMs: fb.delayMs, parts: [text(chatScript.loading)], trace: h.k.traceKey(chatScript.loadingTrace) }
  }
  const disc = pick('gorgias|ticket|refund|customer service') as { match: string; delayMs: number; reply: { text: string }[]; trace: string }
  if (h.demo.scenario === 'Tool disconnected' && new RegExp(disc.match, 'i').test(q)) {
    return { thinking: fb.thinking, delayMs: fb.delayMs, parts: [{ type: 'error', text: disc.reply[0].text, retryQuestion: q }], trace: h.k.traceKey(disc.trace) }
  }
  const web = webScript(h, q)
  if (web) return web
  if (LINK_ASK.test(q)) return linkRemovedScript(h)
  if (HELPERS_ASK.test(q)) return helpersScript(h)
  const sample = sampleAnswer(q, 'store')
  if (sample) return sample
  // A question a chat already asked gets that chat's own answer (Regenerate on a seeded chat, the suggestions).
  const own = seeded(h, q, chatId)
  if (own) return own
  const checkTools = checkToolsScript(h, q)
  if (checkTools) return checkTools
  if (LONG_TASK_ASK.test(q)) {
    return {
      thinking: ['mcp__apps__products_search', 'mcp__apps__shipbob_billing_get_transaction_fees'],
      delayMs: fb.delayMs,
      trace: h.k.traceKey('catalog-audit-start'),
      parts: [{ type: 'text', text: "Pulled Shopify's active catalog (216 variants across 48 products) and the last 60 days of ShipBob fulfillment costs. Mapping apparel margins first before moving on to drinkware and packs." }],
      longJob: {
        progressLabel: 'Checking variant margins on Shopify',
        progressSteps: [
          { label: 'Joining 60-day ShipBob return postage', helpers: 1 },
          { label: 'Writing final margin comparison', helpers: 0 },
        ],
        carryOnText: 'Finished checking every SKU across Shopify and ShipBob. Two variants dropped below 35% net margin after return postage: Trail Shell Jacket (Olive, M) at 33% and Summit Fleece (Slate, S) at 34%.',
        trace: h.k.traceKey('long-job-run'),
      },
    }
  }
  // Ask Inhouse about a finding sends its facts as the quote (src/state/today.ts `findingFacts`): the answer starts from them.
  const p = quote !== undefined ? h.read().problems.find(x => quote.startsWith(`${x.title.replace(/\.$/, '')}.`)) : undefined
  if (p) {
    const s = pick('Ask about a finding: {problem title}') as { thinking: string[]; delayMs: number }
    const found = p.found.map(([t]) => t).join('')
    return { thinking: s.thinking, delayMs: s.delayMs, trace: 'generic', parts: [text(`${found} Suggested next step: ${p.next}.`)] }
  }
  // A skill's page's "Edit in a task": the brand's own skill is changed (dated now); ours are Inhouse's to change.
  const edit = /^change the "([^"]+)" skill\b/i.exec(q.trim())
  if (edit) {
    const name = edit[1]!
    const skill = [...h.state.skillsExtra, ...h.read().skills].find(s => s.n === name)
    if (skill?.mine) {
      return {
        thinking: ['Read', 'mcp__inhouse__skill_save'], delayMs: fb.delayMs, trace: 'generic',
        parts: [text(`Saved the changes to "${name}". Your Inhouse agent uses them from your next task.`)],
        after: () => h.k.changeSkill(name),
      }
    }
    if (skill) return { thinking: fb.thinking.slice(0, 1), delayMs: fb.delayMs, trace: 'generic', parts: [text(`"${name}" is one of the built-in skills from Inhouse, so it can't be changed from a task.`)] }
  }
  // The same guard as routines: "Any new skill ideas?" is a question, not a request to make one.
  if (isRequest(q) && /\b(create|make|build|add|new|teach)\b.{0,14}\bskill\b/i.test(q)) {
    const s = pick('(create|make|build|add|new|teach) … skill') as { thinking: string[]; delayMs: number; reply: { type: string; text?: string }[]; trace: string }
    // A person keeps at most 10 private skills; the product's skill tool refuses the 11th in these words. Checked when
    // the answer is shown, since another chat may have saved one meanwhile, and not counting the skill this run replaces.
    const capped = (replaces?: string): boolean => {
      const old = replaces ? h.runInfo.get(replaces)?.skill : undefined
      return [...h.state.skillsExtra, ...h.read().skills].filter(x => x.mine && (x.visibility ?? 'team') === 'private' && skillMaker(x) === h.k.meName() && x.n !== old).length >= BRAND_PRIVATE_SKILLS_MAX
    }
    const skill = skillFromRequest(q, h.k.tools)
    // The answer's footer links its steps, so the reply carries no work row of its own (one link per answer).
    return {
      thinking: s.thinking, delayMs: s.delayMs, trace: h.k.traceKey(s.trace),
      parts: [text(s.reply.find(x => x.type === 'text')!.text!), { type: 'skill', skill }],
      refuse: replaces => (capped(replaces) ? text(`Not saved. ${PRIVATE_SKILLS_FULL_TEXT}`) : null),
      after: (info, replaces) => {
        const def: SkillDef = { n: skill.name, d: skill.desc, icon: 'menu_book', need: 0, by: `${h.k.meName()}, in a task`, used: 'New today', mine: true, canChange: true, madeByMe: true, visibility: 'private',
          body: madeSkillBody(skill.desc, skill.tools) }
        // Regenerate or Edit of the question that made a skill updates that skill instead of adding a second.
        const old = replaces ? h.runInfo.get(replaces)?.skill : undefined
        const at = old === undefined ? -1 : h.state.skillsExtra.findIndex(x => x.n === old)
        const skillsExtra = at < 0 ? [def, ...h.state.skillsExtra] : h.state.skillsExtra.map((x, i) => (i === at ? def : x))
        h.commit({ skillsExtra })
        info.skill = def.n
      },
    }
  }
  const r = pick('every|each|daily|weekly|remind|routine|schedule') as { match: string; thinking: string[]; delayMs: number; reply: { type: string; text?: string }[]; trace: string }
  if (isScheduleRequest(q)) {
    // A schedule with no time (or no day, or a time that can't be) makes nothing yet: the agent asks.
    const routine = routineFromRequest(q, '', demoNow(h.startedAt))
    if (!routine) return { thinking: r.thinking.slice(0, 1), delayMs: fb.delayMs, trace: 'generic', parts: [text(askFor(q))] }
    return {
      thinking: r.thinking, delayMs: r.delayMs, trace: h.k.traceKey(r.trace),
      parts: [text(r.reply.find(x => x.type === 'text')!.text!), { type: 'routine', routine }],
    }
  }
  if (/stuck/i.test(q)) {
    const s = pick('stuck') as { thinking: string[]; delayMs: number }
    const seedText = (seedChat.turns[1] as { agent: { text?: string }[] }).agent[0].text!
    return { thinking: s.thinking, delayMs: s.delayMs, trace: 'stuck', parts: [text(seedText), { type: 'table', table: seedTable }] }
  }
  if (SAVED_FILES_ASK.test(q)) {
    return { thinking: ['mcp__apps__orders_search', 'Write'], delayMs: fb.delayMs, trace: 'generic', parts: [text(SAVED_FILES_ANSWER)], files: DEMO_FILES.filter(f => f.name !== OUTSIDE_PAGE && f.name !== SLIDES_FILE && f.name !== REPORT_CHART && !EVERY_FORMAT_FILES.has(f.name) && !MEDIA_FILES.has(f.name)) }
  }
  if (IMAGE_AGAIN_ASK.test(q)) {
    return { thinking: [...IMAGES_STEPS], delayMs: 1700, trace: 'generic', parts: [text(IMAGES_ANSWER.again)], images: { call: 2, make: 1, order: [1] } }
  }
  if (IMAGES_ASK.test(q)) {
    if (IMAGES_PAGE_ASK.test(q)) {
      return { thinking: [...IMAGES_STEPS], delayMs: 1700, trace: 'generic', parts: [text(IMAGES_ANSWER.page)], images: { call: 3, make: 2, order: [2, 1], then: ['Write'], forFile: true }, files: DEMO_FILES.filter(f => f.name === IMAGES_PAGE) }
    }
    if (IMAGES_BEST_ASK.test(q)) {
      return {
        thinking: [...IMAGES_STEPS], delayMs: 1700, trace: 'generic', parts: [text(IMAGES_ANSWER.best)],
        images: {
          call: 4, make: 5, order: [2, 1, 4, 3, 5],
          next: { call: 5, make: 5, order: [1, 3, 2, 5, 4], missed: { n: 3, why: 'late' }, next: { call: 6, make: 4, order: [1, 2, 3, 4] } },
          chosen: [[4, 1], [5, 2], [6, 2], [5, 5], [4, 4], [6, 3], [5, 1], [5, 4]],
        },
      }
    }
    const ten = /\b(ten|10)\b/i.test(q)
    return {
      thinking: [...IMAGES_STEPS], delayMs: 1700, trace: 'generic', parts: [text(ten ? IMAGES_ANSWER.all : IMAGES_ANSWER.some)],
      images: ten ? { call: 1, make: 10, order: [2, 7, 4, 1, 10, 3, 5, 9, 8, 6] } : { call: 0, make: 4, order: [2, 4, 1, 3], missed: { n: 3, why: 'late' } },
    }
  }
  if (MEDIA_ASK.test(q)) {
    return { thinking: [...MEDIA_STEPS], delayMs: fb.delayMs, trace: 'generic', parts: [{ type: 'text', text: MEDIA_ANSWER, toolLinks: [MEDIA_TOOL_LINK] }], files: DEMO_FILES.filter(f => MEDIA_FILES.has(f.name)) }
  }
  if (ALLOWED_STOCK_ASK.test(q)) {
    return {
      thinking: ['mcp__apps__inventory_levels_get', 'mcp__actions__shopify_inventory_restock'], delayMs: 2400, trace: h.k.traceKey('stock-allowed'),
      parts: [text('Done. Item 8012 has 40 more units at location 601. Adding stock is on Always allow, so I didn\'t ask first.')],
    }
  }
  if (CHECK_BACK_ASK.test(q)) {
    const then: Script = {
      thinking: [...CHECK_BACK_STEPS_AFTER], delayMs: fb.delayMs, trace: 'generic',
      parts: [{ type: 'text', text: CHECK_BACK_RESULT, toolLinks: [MEDIA_TOOL_LINK] }], files: DEMO_FILES.filter(f => CHECK_BACK_FILES.has(f.name)),
    }
    // A step every 800 ms (mock-data.ts THINKING_STEP_MS): all four steps show before the words.
    return { thinking: [...CHECK_BACK_STEPS], delayMs: 3400, trace: 'generic', parts: [text(CHECK_BACK_FIRST)], checkBack: { afterMs: CHECK_BACK_MS, note: CHECK_BACK_NOTE, then } }
  }
  if (SLIDES_ASK.test(q)) {
    return { thinking: ['Write'], delayMs: fb.delayMs, trace: 'generic', parts: [text(SLIDES_ANSWER)], files: DEMO_FILES.filter(f => f.name === SLIDES_FILE) }
  }
  if (EVERY_FORMAT_ASK.test(q)) {
    return { thinking: ['Write'], delayMs: fb.delayMs, trace: 'generic', parts: [text(EVERY_FORMAT_ANSWER)], files: DEMO_FILES.filter(f => EVERY_FORMAT_FILES.has(f.name)) }
  }
  if (OUTSIDE_PAGE_ASK.test(q)) {
    return { thinking: ['Write'], delayMs: fb.delayMs, trace: 'generic', parts: [text(OUTSIDE_PAGE_ANSWER)], files: DEMO_FILES.filter(f => f.name === OUTSIDE_PAGE) }
  }
  // Only where the demo shows the agent's actions (the question lives with them); elsewhere this is an ordinary off-script ask.
  if (QUESTION_ASK.test(q) && h.demo.scenario === 'Normal') {
    // A pending card of several questions is `*`, of one `''` (mock-chat.ts makes the question as it is asked).
    if (QUESTIONS_ASK.test(q)) return { thinking: fb.thinking, delayMs: fb.delayMs, trace: 'generic', parts: [text(QUESTIONS_LEAD), { type: 'question', questionId: '*' }] }
    return { thinking: fb.thinking, delayMs: fb.delayMs, trace: 'generic', parts: [text(QUESTION_LEAD), { type: 'question', questionId: '' }] }
  }
  if (QUERY_ASK.test(q)) {
    return { thinking: fb.thinking, delayMs: fb.delayMs, trace: 'query', parts: [text(QUERY_ANSWER)] }
  }
  if (BROKEN_DIAGRAM_ASK.test(q)) {
    return { thinking: fb.thinking, delayMs: fb.delayMs, trace: 'generic', parts: [text(BROKEN_DIAGRAM_ANSWER)] }
  }
  if (FETCH_ATTACK_ASK.test(q)) {
    return { thinking: fb.thinking, delayMs: fb.delayMs, trace: 'generic', parts: [text(FETCH_ATTACK_ANSWER)] }
  }
  if (DIAGRAM_TYPES_ASK.test(q)) {
    return { thinking: fb.thinking, delayMs: fb.delayMs, trace: 'generic', parts: [text(DIAGRAM_TYPES_ANSWER)] }
  }
  if (HOSTILE_DIAGRAM_ASK.test(q)) {
    return { thinking: fb.thinking, delayMs: fb.delayMs, trace: 'generic', parts: [text(HOSTILE_DIAGRAM_ANSWER)] }
  }
  if (DIAGRAM_ASK.test(q)) {
    return { thinking: fb.thinking, delayMs: fb.delayMs, trace: 'generic', parts: [text(DIAGRAM_ANSWER)] }
  }
  if (CHART_TYPES_ASK.test(q)) {
    return { thinking: ['mcp__apps__orders_search'], notes: [text(CHART_TYPES_NOTE)], delayMs: fb.delayMs, trace: 'generic', parts: [text(CHART_TYPES_ANSWER)] }
  }
  if (LONG_LEGEND_ASK.test(q)) {
    return { thinking: fb.thinking, delayMs: fb.delayMs, trace: 'generic', parts: [text(LONG_LEGEND_ANSWER)] }
  }
  if (MERMAID_CHART_ASK.test(q)) {
    return { thinking: fb.thinking, delayMs: fb.delayMs, trace: 'generic', parts: [text(MERMAID_CHART_ANSWER)] }
  }
  if (CHART_ASK.test(q)) {
    // As a chart turn goes on house: the orders read, then a script that shapes them, with the model's word about its
    // code just before it (drawn in the steps row, not as a bubble).
    return { thinking: ['mcp__apps__orders_search', 'mcp__apps__code_run'], notes: [undefined, text(CHART_CODE_NOTE)], delayMs: fb.delayMs, trace: 'generic', parts: [text(CHART_ANSWER)] }
  }
  // A note is its words, or a table shown on the way (the file's table shape, as the seed thread's).
  const note = (n: string | ({ type: 'table' } & TablePart)): MessagePart => {
    if (typeof n === 'string') return text(n)
    const { type: _type, ...table } = n
    return { type: 'table', table }
  }
  const plain = (match: string, re: RegExp): Script | null => {
    const s = pick(match) as { thinking: string[]; notes?: (string | ({ type: 'table' } & TablePart))[]; delayMs: number; reply: { text: string }[]; trace: string }
    return re.test(q) ? { thinking: s.thinking, ...(s.notes ? { notes: s.notes.map(note) } : {}), delayMs: s.delayMs, trace: h.k.traceKey(s.trace), parts: [text(s.reply[0].text)] } : null
  }
  // "Black Friday" is checked before "Friday", so the dictated question gets its own answer. A Library ask (the
  // library_search and library_get) comes first: "the price list I uploaded" names no other script's words. A delete
  // ask comes before it and never takes its reply: "delete the price list file from the Library" is a Library ask too.
  const scripted = libraryDeleteScript(h, q, saved) ?? (isLibraryDeleteAsk(q) ? null : libraryScript(h, q, () => plain('price list|uploaded|library', /./))) ?? plain('refund', /refund/i) ?? plain('black friday|run out', /black friday|run out/i)
    ?? plain('purchase order|running late', /purchase orders?|running late/i) ?? plain('friday|feature|email', /friday|feature|email/i)
  if (scripted) return scripted
  // Off-script: what the agent can't answer from the tools, then the suggested questions as chips.
  // The tools it can read now: not the one whose login expired.
  const { connection } = h.read().tools
  const readable = listNames(h.k.tools.connected.filter(k => !connection[k]).map(k => h.k.tools.details[k].name))
  return { thinking: fb.thinking, delayMs: fb.delayMs, trace: h.k.traceKey(fb.trace), parts: [text(fb.reply[0].text.replace('{tools}', readable)), { type: 'suggestions', questions: sampleQuestions({ tools: h.k.tools.connected.filter(k => !connection[k]), dayIndex: dayIndexOf(calendarOf(demoNow(h.startedAt).getTime(), display())) }).questions.map(x => x.text) }] }
}

