// @vitest-environment jsdom
// What a page says while one of its answers is still on its way, and once it couldn't be read (testing/app-sweep/). The
// app starts with every list empty, so a page that forgets to ask whether its list is in says "0 members", "No model yet"
// or nothing at all, and a person believes it. Each page opens once for every answer it reads and once with all of them
// missing: held, then failed, then given again. Until they're in, it may say only what it also says with everything in,
// or that it's loading or couldn't load; when they fail it says so, and its Retry brings the whole page back. What it leaves
// out while it waits isn't judged: a grey row has no words.
import { act } from 'react'
import { beforeAll, expect, test, vi } from 'vitest'
import type { Answer } from './agent/http/transport'
import { settingsTabs } from './screens/settings/menu'
import { setsOf } from './state/new-task-sets'
import { plainly } from './testing/app-sweep/answers'
import { openApp, stubBrowser } from './testing/app-sweep/app'
import type { Fate } from './testing/app-sweep/app'
import { serverOf } from './testing/app-sweep/promises'
import { PAGES } from './testing/app-sweep/sweep'

const FAILED = /[Cc]ouldn't (?:load|read|reach|open|be reached)\b|\bdidn't answer\b/
/** A line that says an answer is on its way or couldn't be read, Today's own panel for it included. */
const TELLS = new RegExp(`^(?:Loading|Reading|Opening)\\b|${FAILED.source}|^Something went wrong\\. Try again\\.$|^(?:Retry|Try again|Dismiss)$|^(?:today's cards|your tools|your routines)$|^Your connection dropped while reading them\\.|^Check your connection and try again\\.$`)
/** The first button that asks again for what couldn't be read: it stands beside the words that say so. */
const retry = () => [...document.querySelectorAll('button')].find(b => {
  if (b.disabled || !/\b(?:Retry|Try again)$/.test(b.textContent)) return false
  let beside: Element | null = b
  for (let up = 0; up < 4 && beside && !FAILED.test(beside.textContent); up++) beside = beside.parentElement
  return beside !== null && FAILED.test(beside.textContent)
})

const strings = (v: unknown): string[] => (typeof v === 'string' ? [v.trim()] : typeof v === 'object' && v !== null ? Object.values(v).flatMap(strings) : [])
/** The cards New Task deals when its tools can't be read, and the ones it had: the questions themselves, never what the page claims beside them. */
const CARDS = new Set(strings([setsOf({ from: 'starter', tools: null, custom: [] }), setsOf({ from: 'unreadable', fix: null })]))
const BESIDE_CARDS = /^(?:For you|Your own picks come after the first check|Under a minute|About \d+ min|I can't read any of your tools right now\.|Manage tools|While your tools are off|These work without them)$/

/** A line a page may say or lose without an answer, and why nobody is misled. Each is needed: one no page uses fails. */
interface Fine {
  missing: Answer[]
  /** Only these pages; else every page. */
  pages?: string[]
  line: { test: (line: string) => boolean }
  why: string
}
const FINE: Fine[] = [
  { missing: ['actions', 'questions', 'today', 'routines', 'tools'], line: /^(?:Approvals, )?\d+(?: waiting.*)?$|^,$|^Approvals$/, why: "the Approvals badge and Today's line count what is read so far (shell/asks-count.ts)" },
  { missing: ['notifications'], line: /^(?:Notifications.*|\d+)$/, why: 'the bell has no number without its list, and says why once opened' },
  { missing: ['tools'], line: /tools connected$|^Tools read in this task$/, why: "the composer's tools button has no count without the list" },
  { missing: ['tools'], pages: ['New Task'], line: { test: l => CARDS.has(l) || BESIDE_CARDS.test(l) }, why: 'the ideas are then the starters for any tool, with no line about which are connected' },
  { missing: ['chatJob'], pages: ['a task'], line: /^(?:Working on a long job.*|(?:\w+ ){2}\d{5}|·|\d+ helpers working|Cancel job)$/, why: "the job's card is read again on the next event of its run (screens/chat/JobStatus.tsx)" },
  { missing: ['tools'], pages: ['Usage'], line: /^(?:\w+ ){2}\d{5}$/, why: 'a tool goes by the name Usage has for it' },
  { missing: ['tools'], pages: ['Routines', 'a routine'], line: /^(?:Uses .*|1 tool, read only|Read only)$/, why: 'that it only reads is right; which tool it reads comes with the list' },
  { missing: ['connection'], pages: ['a tool being connected'], line: /^(?:Address|Today at|\d+:\d\d\s[AP]M|Copy details)$/, why: 'a screen reader hears the first step until the connection says which it is at; a failure says when, and gives its details' },
  { missing: ['connection'], pages: ['a tool being connected'], line: /^Add a connector$/, why: "the dialog's title is the step someone is on, and names the tool (Connect <name>) once the connection says which" },
  { missing: ['members'], pages: ['Usage', ...settingsTabs.map(t => `Settings, ${t}`)], line: /^[A-Z]{2}$/, why: 'initials stand in for the photos the team list has' },
  { missing: ['members'], pages: ['Settings, you-general'], line: /^(?:\w+ ){2}\d{5}$/, why: 'only the job title under the name is missing' },
  { missing: ['models'], pages: ['Today'], line: /^(?:Model: )?(?:\w+ ){2}\d{5}$|^Send$/, why: 'Send says why it waits; the bar with Retry shows once the composer is open' },
  { missing: ['trace'], pages: ['a routine'], line: /^Steps$/, why: "steps that couldn't be read aren't offered (screens/chat/traces.ts)" },
]

/** A page its list's own page stands in for until that list is in: meanwhile it may say what that one says with everything in. */
const STAND_IN: Record<string, { missing: Answer; page: string }> = {
  'a tool': { missing: 'tools', page: 'Tools' },
  'a tool connected by address': { missing: 'tools', page: 'Tools' },
  'Slack': { missing: 'tools', page: 'Tools' },
  'a skill': { missing: 'skills', page: 'Skills' },
}

/** What a page can't open without: with one of these missing there's no app yet, only its start screen. */
const START: Answer[] = ['me', 'settings']
const used = new Set<Fine>()

stubBrowser()
// This file's own imports start the demo's background load: done with before the first page resets the modules under it.
beforeAll(() => vi.dynamicImportSettled())

/** The words of a page with everything in. */
async function wholeOf(page: string) {
  const link = PAGES.find(([name]) => name === page)![1]
  const server = () => serverOf(plainly, link.role)
  const hash = link(server())
  if (hash === null) return expect.fail(`the plain answers hold nothing for "${page}" to open: fix its link (testing/app-sweep/sweep.ts)`)
  const { lines, reads, problems } = await openApp(hash, server())
  expect(problems).toEqual([])
  return { hash, server, lines, reads: [...new Set(reads.map(r => r.schema))] }
}

/** Opens the page with `missing` held, then failed, then given again: what's wrong with what it says, a line each. */
async function without(page: string, { hash, server, lines: whole }: Awaited<ReturnType<typeof wholeOf>>, missing: readonly Answer[], standIn: readonly string[]): Promise<string[]> {
  const wrong: string[] = []
  const fine = (line: string) => FINE.some(f => f.missing.some(a => missing.includes(a)) && (f.pages?.includes(page) ?? true) && f.line.test(line) && used.add(f))
  const beyond = (lines: readonly string[]) => [...new Set(lines)].filter(l => !whole.includes(l) && !standIn.includes(l) && !TELLS.test(l) && !fine(l))
  const lost = (lines: readonly string[]) => [...new Set(whole)].filter(l => !lines.includes(l))
  const list = (lines: readonly string[]) => lines.slice(0, 4).map(l => `"${l.slice(0, 100)}"`).join(', ')
  const what = missing.length > 1 ? 'every answer' : missing[0]!

  let fate: Fate = 'held'
  await openApp(hash, server(), r => (missing.includes(r.schema) ? fate : 'answered'), async ({ lines, settle }) => {
    const early = beyond(lines())
    if (early.length) wrong.push(`while ${what} is on its way, it already says ${list(early)}`)

    fate = 'failed'
    await settle()
    const failed = lines()
    const claims = beyond(failed).filter(l => !early.includes(l))
    if (claims.length) wrong.push(`when ${what} can't be read, it says ${list(claims)}`)
    const gone = lost(failed).filter(l => !fine(l))
    if (gone.length && !failed.some(l => TELLS.test(l) && !whole.includes(l))) { wrong.push(`when ${what} can't be read, it drops ${list(gone)} and says nothing`); return }

    fate = 'answered'
    for (let tries = 0; tries < 10; tries++) {
      const again = retry()
      if (!again) break
      await act(async () => { again.click() })
      await settle()
    }
    const back = lost(lines()).filter(l => !fine(l))
    if (back.length) wrong.push(`when ${what} can be read again, Retry doesn't bring back ${list(back)}`)
  })
  return wrong
}

test.each(PAGES)('%s says nothing false while an answer is missing', async name => {
  const whole = await wholeOf(name)
  const { reads } = whole
  const standIn = STAND_IN[name]
  const itsLines = standIn ? (await wholeOf(standIn.page)).lines : []
  const wrong: string[] = []
  for (const missing of [...reads.map(r => [r]), reads.filter(r => !START.includes(r))]) wrong.push(...await without(name, whole, missing, standIn && missing.includes(standIn.missing) ? itsLines : []))
  if (wrong.length > 0) expect.fail(wrong.join('\n'))
}, 120_000)

test('every line of FINE is needed', () => {
  expect(FINE.filter(f => !used.has(f)).map(f => `${f.missing.join()}: ${f.why}`).join('\n'), 'no page needs these any more: delete them').toBe('')
})
