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
//   today or the Monday before both count. A script (`code_run`) that gives the search that `processedFrom` counts as well.
import type { Case, Expect } from '../types.ts'
import { DEFAULT_TZ } from '../../server/usage/month.ts'
import { intlZone } from '../../server/routines/slots.ts'
import { plusDays } from '../../shared/reorder.ts'

/** This week's Monday in `timeZone` at `nowMs` (YYYY-MM-DD), and on a Monday the Monday before too. */
export function mondaysOf(nowMs: number, timeZone: string): string[] {
  const { date } = intlZone(timeZone)(nowMs)
  const weekday = new Date(date).getUTCDay()
  const monday = plusDays(date, -((weekday + 6) % 7))
  return weekday === 1 ? [monday, plusDays(monday, -7)] : [monday]
}

/** `processedFrom` from one of `mondays`: its date, or the Sunday before it from 12:00 on (that midnight in UTC, east of it). */
export function sinceMondayArg(mondays: readonly string[]): RegExp {
  // The grader tests a string value as it is (evals/grade.ts `matches`), so no quotes around it.
  const alts = mondays.flatMap(m => [`${m}(?:T|\\s|$)`, `${plusDays(m, -1)}T(?:1[2-9]|2[0-3])`])
  return new RegExp(`^(?:${alts.join('|')})`)
}

/**
 * The `processedFrom` each `orders_search` of a script is given, in the call itself or in the object it names, when it is
 * written out as text. Comments are dropped and every text is set aside first, so neither can pass for code.
 */
function datesSearchedFrom(code: string): string[] {
  const texts: string[] = []
  const bare = code.replace(/("|'|`)((?:\\[\s\S]|(?!\1)[^\\])*)\1|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_all, quote: string | undefined, text: string) =>
    quote === undefined ? ' ' : text === 'processedFrom' ? text : `@${texts.push(text) - 1}@`)
  const from = String.raw`\{[^{}]*?\bprocessedFrom\s*:\s*@(\d+)@`
  return [...bare.matchAll(/\borders_search\(\s*([\w$]*)/g)].flatMap((call) => {
    const name = call[1]!
    const given = name === '' ? new RegExp(`^orders_search\\(\\s*${from}`).exec(bare.slice(call.index)) : new RegExp(`(?<![\\w$.])${name.replaceAll('$', '\\$')}\\s*=\\s*${from}`).exec(bare)
    return given ? [texts[Number(given[1])]!] : []
  })
}

/** An orders search from one of `mondays`, called directly or in a script. */
const searchedSince = (mondays: readonly string[]): NonNullable<Expect['says']> => (_last, _whole, _first, calls) => {
  const dates = calls.flatMap(({ name, input }) => (name === 'orders_search' ? [input.processedFrom] : name === 'code_run' && typeof input.code === 'string' ? datesSearchedFrom(input.code) : []))
  return dates.some((d) => typeof d === 'string' && sinceMondayArg(mondays).test(d)) ? null : `no orders search from ${mondays.join(' or ')}`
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
        expect: { tool: ['orders_search', 'code_run'], says: searchedSince(mondaysOf(nowMs, timeZone)), notCalled: ['Bash'] },
      }],
    },
  ]
}

export const TELL_AGENT_CASES: Case[] = tellAgentCases()
