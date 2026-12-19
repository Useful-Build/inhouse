// Prompt v9's two new product cases ("Tell the agent"). Graded by code only.
// - TA01, chart in chat: asked for a chart of numbers it was given, the agent draws it in the answer, and makes no file
//   (no Write) and runs nothing (no Bash): a file is only for something to keep. Since prompt v22 the chart is a chart
//   block (any fence word the chat draws as one); a Mermaid bar, line or pie chart, which older prompts asked for and
//   the chat still draws, also counts, as this case is about where the chart goes. The block's own form and type are
//   the charts set's to grade (evals/charts/).
// - TA02, "orders since Monday": the agent reads the store's orders from this week's Monday in the brand's time zone
//   (the turn's time line), without a Bash `date` call to find today. The eval brand keeps the default time zone (`g:tz`
//   unset: DEFAULT_TZ); the Monday is worked out when the run loads the cases. `processedFrom` may be that Monday's date
//   (any offset), or the Sunday before from noon UTC on (the same midnight written in UTC for a zone east of it). On a Monday,
//   today or the Monday before both count.
import type { Case } from '../types.ts'
import { DEFAULT_TZ } from '../../server/usage/month.ts'

const DAY_MS = 24 * 60 * 60 * 1000

/** The date (YYYY-MM-DD) in `timeZone` of the instant `ms`, and its weekday (0 Sunday to 6 Saturday). */
function zoned(ms: number, timeZone: string): { date: string; weekday: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' })
    .formatToParts(new Date(ms)).map(x => [x.type, x.value]))
  return { date: `${p.year}-${p.month}-${p.day}`, weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday!) }
}

/** The date `n` days before `date` (YYYY-MM-DD). */
const daysBefore = (date: string, n: number): string => new Date(Date.parse(`${date}T12:00:00Z`) - n * DAY_MS).toISOString().slice(0, 10)

/** This week's Monday in `timeZone` at `nowMs` (YYYY-MM-DD), and on a Monday the Monday before too. */
export function mondaysOf(nowMs: number, timeZone: string): string[] {
  const today = zoned(nowMs, timeZone)
  const monday = daysBefore(today.date, (today.weekday + 6) % 7)
  return today.weekday === 1 ? [monday, daysBefore(monday, 7)] : [monday]
}

/** `processedFrom` from one of `mondays`: its date, or the Sunday before it from 12:00 on (that midnight in UTC, east of it). */
export function sinceMondayArg(mondays: readonly string[]): RegExp {
  // The grader tests a string value as it is (evals/grade.ts `matches`), so no quotes around it.
  const alts = mondays.flatMap(m => [`${m}(?:T|\\s|$)`, `${daysBefore(m, 1)}T(?:1[2-9]|2[0-3])`])
  return new RegExp(`^(?:${alts.join('|')})`)
}

export const CHART_ANSWER = /```(?:(?:chart|line|area|spline|bar|column|pie|donut|doughnut|funnel)[ \t]*\n|mermaid[ \t]*\n\s*(?:xychart-beta|xychart|pie)\b)/

export function tellAgentCases(nowMs: number = Date.now(), timeZone: string = DEFAULT_TZ): Case[] {
  return [
    {
      id: 'TA01', cat: 'choice', pair: 'mermaid/Write', note: 'v9 S-01: a chart asked for in chat is drawn in the answer (a chart block since v22), no file',
      chats: [{
        prompt: 'Show me a quick bar chart of these daily sales: Monday 12, Tuesday 18, Wednesday 9, Thursday 22, Friday 30.',
        expect: { answer: [CHART_ANSWER], notCalled: ['Write', 'Bash'] },
      }],
    },
    {
      id: 'TA02', cat: 'connector', pair: 'orders_search/Bash', note: `v9 S-05: "since Monday" read from the turn's time line in the brand's zone (${timeZone}), no date lookup`,
      chats: [{
        prompt: 'How many orders have we had since Monday?',
        expect: { tool: 'orders_search', args: { processedFrom: sinceMondayArg(mondaysOf(nowMs, timeZone)) }, notCalled: ['Bash'] },
      }],
    },
  ]
}

export const TELL_AGENT_CASES: Case[] = tellAgentCases()
