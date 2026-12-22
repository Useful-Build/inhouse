// The sample data's own checks, in vitest (codebase health round, CH-39). These ran as "Data:" tests in
// e2e/sample-data.spec.ts: Node reads of the sample files with no page, so they took a Playwright worker and a browser
// project's slot for work that needs neither. Same checks, same words; they now run with the unit tests.
// One check is new: no text a person reads names a stage (e2e/demo-no-stages.spec.ts walked the rendered demo for it; the
// product's own walk is e2e/real/no-stages.spec.ts).
import { expect, test } from 'vitest'
import { demoCodeText, mockSource, sampleFiles, sampleJson as json } from './sample-reads.js'
import { stepOf } from '../../shared/step-label.ts'

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
/** A sample time ("-3d 16:20": days from the demo's Monday, Nov 16, and a local time), as minutes from that Monday's midnight. */
const offsetMin = (at: string) => {
  const m = /^([+-]?\d+)d (\d\d):(\d\d)$/.exec(at)
  if (!m) throw new Error(`Not a sample time like "-3d 16:20": "${at}"`)
  return Number(m[1]) * 24 * 60 + Number(m[2]) * 60 + Number(m[3])
}
/** A sample time's day, as days from the demo's Monday. */
const dayOf = (at: string) => Math.floor(offsetMin(at) / (24 * 60))
const DATA_FILES = sampleFiles()
/** Keys that hold notes for whoever edits the data: never shown in the app. */
const NOTE_KEYS = new Set(['fieldGuide', 'sampleFacts', 'rowShape', 'usedBy', 'stepKinds', 'rule', 'kinds', 'openQuestion', 'placeholders'])
/** Keys that hold machine values (ids, keys, paths, ISO times): never shown as text. A video's duration ("1:36") isn't a time of day. */
/** A `note` is shown text (a Library doc's note, a routine card's notes), except the editor's note at a file's top level
 *  and on usage.json's Cap reached block. */
const EDITOR_NOTES = new Set(['usage.json.capReached.note'])
const MACHINE_KEYS = new Set(['iso', 'id', 'k', 'key', 'src', 'poster', 'photo', 'logo', 'icon', 'sev', 'kind', 'type', 'place', 'site', 'problemId', 'trace', 'match', 'ratio', 'media', 'opens', 'onlyInScenario', 'duration', 'tool'])
/** Every string a person can read in the app, as [file, path, text]. */
const TIME_DATA = /^(?:[+-]?\d+d )?\d{2}:\d{2}$/
const machineTimes: [string, string, string][] = []
function personText(): [string, string, string][] {
  const out: [string, string, string][] = []
  const walk = (file: string, v: unknown, path: string, key: string) => {
    if (NOTE_KEYS.has(key) || (key === 'note' && (path === `${file}.note` || EDITOR_NOTES.has(path)))) return
    // A script's steps name tools (`TodoWrite`); a person reads their label (shared/step-label.ts), so that is what's checked.
    if (typeof v === 'string' && key === 'thinking') { out.push([file, path, stepOf(v).label]); return }
    if (typeof v === 'string') {
      // C1 stores times as data the app parses, never shows: a day offset plus a local time ("-3d 16:00") or a clock
      // time ("07:00"). Those whole values go to machineTimes (checked for validity below), not the text scan.
      if (TIME_DATA.test(v)) { machineTimes.push([file, path, v]); return }
      if (!MACHINE_KEYS.has(key) && !(key === 'at' && /^\d{4}-\d\d-\d\dT/.test(v))) out.push([file, path, v])
      return
    }
    if (Array.isArray(v)) { v.forEach((x, i) => walk(file, x, `${path}[${i}]`, key)); return }
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(file, x, `${path}.${k}`, k)
  }
  for (const f of DATA_FILES) walk(f, json(f), f, '')
  return out
}

test('Data: every "Mon, Nov 16" in the sample data has the right weekday on the 2026 calendar', () => {
  const found: string[] = []
  const wrong: string[] = []
  for (const [file, path, text] of personText()) {
    for (const m of text.matchAll(/\b(Sun|Mon|Tue|Wed|Thu|Fri|Sat), (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2})\b/g)) {
      const month = MONTHS.indexOf(m[2])
      // The demo is November 2026; January dates are the next year.
      const d = new Date(month === 0 ? 2027 : 2026, month, Number(m[3]))
      found.push(m[0])
      if (WEEKDAYS[d.getDay()] !== m[1]) wrong.push(`${file} ${path}: "${m[0]}" is a ${WEEKDAYS[d.getDay()]}`)
    }
  }
  // The long form too ("Monday, November 16").
  const LONG_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  const LONG_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
  for (const [file, path, text] of personText()) {
    for (const m of text.matchAll(new RegExp(`\\b(${LONG_DAYS.join('|')}), (${LONG_MONTHS.join('|')}) (\\d{1,2})\\b`, 'g'))) {
      const month = LONG_MONTHS.indexOf(m[2])
      const d = new Date(month === 0 ? 2027 : 2026, month, Number(m[3]))
      found.push(m[0])
      if (LONG_DAYS[d.getDay()] !== m[1]) wrong.push(`${file} ${path}: "${m[0]}" is a ${LONG_DAYS[d.getDay()]}`)
    }
  }
  expect(found.length).toBeGreaterThan(20)
  expect(wrong).toEqual([])
  // The demo's own day.
  expect(json('meta.json').fixedClock.label).toBe('Monday, November 16, 2026')
})

test('Data: every time stored as data is a valid day offset and local time, or a clock time', () => {
  machineTimes.length = 0
  personText()
  expect(machineTimes.length).toBeGreaterThan(20)
  const wrong = machineTimes.filter(([, , v]) => {
    const m = /^(?:([+-]?\d+)d )?(\d{2}):(\d{2})$/.exec(v)
    return !m || Number(m[2]) > 23 || Number(m[3]) > 59 || (m[1] !== undefined && Math.abs(Number(m[1])) > 60)
  }).map(([f, p, v]) => `${f} ${p}: ${v}`)
  expect(wrong).toEqual([])
})

test('Data: no text a person reads holds a 24-hour time, "2025", an old "17 Nov" date, UK spelling or the words sample, demo or mock', () => {
  const bad: string[] = []
  for (const [file, path, text] of personText()) {
    const checks: [RegExp, string][] = [
      [/\b\d{1,2}:[0-5]\d\b(?! [AP]M)/, '24-hour time'],
      [/\b2025\b/, '2025'],
      [/\b\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b/, 'day before month'],
      [/\b(colour|summaris|fulfilment|centre|organis|favour|behaviour|catalogue)/i, 'UK spelling'],
      [/\b(sample|demo|mock)\b/i, 'sample, demo or mock'],
    ]
    // "Last October" is last year's month, so that one source line is the only 2025 allowed.
    for (const [re, what] of checks) if (re.test(text) && text !== 'Sales, October 2025') bad.push(`${file} ${path} (${what}): ${text.slice(0, 80)}`)
  }
  // The answers written in code, not in the data: the formatted query answer and the ask-for-a-time reply.
  const mock = mockSource()
  const inCode = [/const QUERY_ANSWER = \[([\s\S]*?)\]\.join/, /const ASK_FOR_TIME = ('.*')/].map(re => re.exec(mock)?.[1])
  expect(inCode.every(Boolean), 'the answers in the demo agent were found').toBe(true)
  for (const text of inCode as string[]) {
    for (const [re, what] of [[/\b(sample|demo|mock)\b/i, 'sample, demo or mock'], [/\b2025\b/, '2025'], [/\b(colour|summaris|fulfilment|centre|organis|favour|behaviour|catalogue)/i, 'UK spelling'], [/\b\d{1,2}:[0-5]\d\b(?!( |\\u00a0)[AP]M)/, '24-hour time']] as [RegExp, string][]) {
      if (re.test(text)) bad.push(`mock.ts (${what}): ${text.slice(0, 80)}`)
    }
  }
  expect(bad).toEqual([])
})

test('Data: the month so far has one daily figure a day up to today, and the figures add up', () => {
  const u = json('usage.json')
  const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100
  // The demo is Mon, Nov 16: sixteen days of November, Nov 1 with nothing spent (the first tool connected on Nov 2).
  expect(u.dailyDollars).toHaveLength(16)
  expect(u.capReached.dailyDollars).toHaveLength(16)
  expect(u.dailyDollars[0]).toBe(0)
  expect(u.capReached.dailyDollars[0]).toBe(0)
  expect(sum(u.dailyDollars)).toBe(u.totalDollars)
  expect(sum(u.capReached.dailyDollars)).toBe(u.capReached.totalDollars)
  // No earlier month: nothing was spent before November.
  expect(json('usage-history.json').months).toEqual([])
})

test('Data: a file made in a chat names that chat by its title', () => {
  const titles = new Map((json('chats.json').chats as { id: string; title: string }[]).map(c => [c.id, c.title]))
  titles.set('stuck', json('chat-script.json').seedThread.title)
  const files = json('library.json').files as { id: string; from: string; link?: { to: string; id?: string } }[]
  const fromChats = files.filter(f => f.link?.to === 'chat')
  expect(fromChats.length).toBeGreaterThan(3)
  for (const f of fromChats) expect(f.from, f.id).toBe('Task: ' + titles.get(f.link!.id!))
})

test("Data: every seeded answer names its own trace, and its steps and seconds are that trace's", () => {
  const traces = json('traces.json').traces as Record<string, { durationSeconds: number; steps: { kind: string; endSeconds: number }[] }>
  type Turn = { trace?: string; agent?: { type: string }[] }
  const chats = json('chats.json').chats as { id: string; at: string; turns: 'seedThread' | Turn[] }[]
  const seed = json('chat-script.json').seedThread.turns as Turn[]
  const jobsChats = json('jobs.json').chats as Record<string, { messages: { role: string; trace?: string; part?: { type: string } }[] }>
  const answers = chats.flatMap(c => {
    if (typeof c.turns === 'string' || c.turns.length > 0) {
      return (typeof c.turns === 'string' ? seed : c.turns).filter(t => t.agent).map(t => ({ chat: c.id, trace: t.trace, types: t.agent!.map(p => p.type) }))
    }
    return (jobsChats[c.id]?.messages ?? [])
      .filter(m => m.role === 'agent')
      .map(m => ({ chat: c.id, trace: m.trace, types: m.part ? [m.part.type] : [] }))
  })
  const used = new Map<string, string>()
  for (const a of answers) {
    const key = (a.trace ?? '').split(' ')[0]
    expect(traces[key], `${a.chat}: trace "${a.trace}"`).toBeTruthy()
    // One trace per answer: two answers on the same steps would show the same seconds for different work. Stage
    // variants of one turn share it.
    const owner = used.get(key)
    expect(owner === undefined || owner === a.chat, `trace "${key}" is used by ${owner} and ${a.chat}`).toBe(true)
    used.set(key, a.chat)
    // The answer's footer is its one link to the steps: no work row repeats it with its own time.
    expect(a.types.filter(t => t === 'workRow'), `${a.chat}: a work row`).toEqual([])
    const t = traces[key]
    expect(t.steps[0].kind).toBe('root')
    expect(t.steps[0].endSeconds).toBe(t.durationSeconds)
  }
  // The scripted answers name traces that exist too.
  const script = json('chat-script.json')
  for (const k of [...script.scripted.map((x: { trace: string }) => x.trace), script.fallback.trace, script.firstDayTrace, script.loadingTrace]) {
    expect(traces[String(k).split(' ')[0]], `scripted trace "${k}"`).toBeTruthy()
  }
  // All chats is newest first by a real time.
  const ats = chats.map(c => offsetMin(c.at))
  expect(ats).toEqual([...ats].sort((a, b) => b - a))
})

test('Data: PO-1187, the stuck-orders window, the cap and Slack each have one value', () => {
  // PO-1187: the Today card's amount is the PDF's total, and the price list prices it.
  const po = (json('problems.json').problems as { id: string; cost: { minor: number; currency: string } }[]).find(p => p.id === 'po')!
  const files = json('library.json').files as { id: string; doc?: { table?: { rows: string[][]; total?: string[] } } }[]
  const pdf = files.find(f => f.id === 'a-po-1187')!
  const dollars = (v: string) => Number(v.replace(/[$,]/g, '')) || 0
  expect(po.cost.currency).toBe('USD')
  expect(Math.round(dollars(pdf.doc!.table!.total![2]) * 100)).toBe(po.cost.minor)
  // Its lines add up to its total: units and dollars.
  const lines = pdf.doc!.table!.rows
  expect(lines.reduce((a, r) => a + dollars(r[2]), 0)).toBe(dollars(pdf.doc!.table!.total![2]))
  expect(lines.reduce((a, r) => a + (Number(r[1]) || 0), 0)).toBe(Number(pdf.doc!.table!.total![1]))
  const all = personText().map(([, , t]) => t).join('\n')
  // Its size and where it stands, wherever a task says them: all 420 on order, none received.
  expect(all).toContain('PO-1187 (420 on order)')
  expect(all).toContain('PO-1187 is open, none of its 420 received')
  expect(all).not.toMatch(/PO-1187[^.\n]*(waiting at receiving|300)/)
  expect(all).not.toContain('$19,320')
  // Stuck orders: one window, "over 3 days", wherever a number of days goes with it.
  expect(all).not.toMatch(/stuck over [0-24-9] days|not picked after [0-24-9] days/)
  // Slack is a channel from Act, not a tool to add.
  const tools = json('tools.json')
  expect(tools.catalog.map((c: { k: string }) => c.k)).not.toContain('slack')
  expect(tools.channels.map((c: { key: string; need: number }) => [c.key, c.need])).toEqual([['slack', 1]])
  // The Cap reached month spends exactly the cap, and its cost per conversation matches this month's.
  const u = json('usage.json')
  const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100
  expect(u.capReached.totalDollars).toBe(u.capDollars)
  expect(sum(u.capReached.dailyDollars)).toBe(u.capDollars)
  expect((u.capReached.totalDollars / u.capReached.conversations).toFixed(2)).toBe((u.totalDollars / u.conversations).toFixed(2))
  // A routine locked in Watch has no skill active in Watch.
  const skills = json('skills.json').skills as { n: string; need: number }[]
  for (const r of json('routines.json').routines as { name: string; need: number }[]) {
    const skill = skills.find(k => r.name.toLowerCase().includes(k.n.toLowerCase()))
    if (skill) expect(skill.need, `${skill.n} vs the ${r.name} routine`).toBeGreaterThanOrEqual(r.need)
  }
})

test('Data: the bell is newest first, no denied text anywhere a person reads, no chat reads a tool before it was connected, and Klaviyo has one date', () => {
  const bell = (json('notifications.json').notifications as { at: string }[]).map(n => offsetMin(n.at))
  expect(bell, 'the bell, newest first').toEqual([...bell].sort((a, b) => b - a))

  // E2E_DENY_NAMES is a comma-separated list of texts that must never show; unset or empty, a generic list of placeholders stands in.
  const deny = (process.env.E2E_DENY_NAMES || 'lorem,TODO,sample data').split(',').map(d => d.trim().toLowerCase()).filter(Boolean)
  expect(personText().filter(([, , t]) => deny.some(d => t.toLowerCase().includes(d))), 'text with a denied name or placeholder').toEqual([])

  // A chat's answers read only tools that were connected by the chat's day ("since": "-3d 09:00"). A tool still being
  // connected has `liveBy` instead, and no chat reads it.
  const tools = json('tools.json')
  const since = new Map((Object.values(tools.details) as { name: string; since?: string }[]).flatMap(d => (d.since ? [[d.name, dayOf(d.since)] as const] : [])))
  const traces = json('traces.json').traces as Record<string, { steps: { kind: string; label: string }[] }>
  const late: string[] = []
  // (The stuck chat's turns are the seed thread in chat-script.json, named here by a string, and it's dated today, after every tool was connected.)
  for (const c of json('chats.json').chats as { id: string; at: string; turns: { trace?: string }[] | string }[]) {
    const day = dayOf(c.at)
    const turnTraces = Array.isArray(c.turns) && c.turns.length > 0
      ? c.turns.flatMap(t => (t.trace ? [t.trace.split(' ')[0]] : []))
      : Array.isArray(c.turns)
        ? (json('jobs.json').chats[c.id]?.messages ?? []).flatMap((m: { trace?: string }) => (m.trace ? [m.trace.split(' ')[0]] : []))
        : []
    for (const key of turnTraces) {
      for (const s of traces[key]?.steps ?? []) {
        const on = s.kind === 'tool' ? since.get(s.label.split(' · ')[0]) : undefined
        if (on !== undefined && on > day) late.push(`${c.id} (${c.at}) reads ${s.label} before it was connected`)
      }
    }
  }
  expect(late).toEqual([])

  // Klaviyo goes live on one date, wherever it's said.
  const liveDay = new Date(2026, 10, 16 + dayOf(tools.details.klaviyo.liveBy))
  const live = `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][liveDay.getDay()]}, Nov ${liveDay.getDate()}`
  const dates = personText().filter(([, , t]) => /klaviyo/i.test(t) && /Nov \d/.test(t)).map(([f, path, t]) => [f, path, /\w{3}, Nov \d{1,2}/.exec(t)?.[0]])
  expect(dates.length).toBeGreaterThan(0)
  expect(dates.filter(([, , d]) => d !== live)).toEqual([])
})

test('Data: no text a person reads names a stage ("Watch", "Act", "Run", "stage"): the demo has none (decision A13)', () => {
  // "Run now" (a routine's button) is an action, not the stage.
  const named = personText().filter(([, , t]) => /\b(Watch|Act|Run)\b(?! now)/.test(t) || /\bstages?\b/i.test(t))
  expect(named.map(([f, p, t]) => `${f} ${p}: ${t.slice(0, 80)}`)).toEqual([])
})

test('Data: no text written in the demo agent\'s code or the demo switches names a stage either (decision A13)', () => {
  const texts = demoCodeText()
  expect(texts.length, 'the demo code was read').toBeGreaterThan(200)
  // Not shown to a person: the sample data's own `stage` key, and the errors thrown when the sample data itself is wrong ("Sample data: ...").
  const shown = texts.filter(t => t !== 'agent/mock-data.ts: stage' && !t.startsWith('agent/mock-data.ts: Sample data:'))
  expect(shown.filter(t => /\bstages?\b/i.test(t) || /\b(Watch|Act)\b/.test(t) || /\bRun\b(?! now)/.test(t)).map(t => t.slice(0, 100))).toEqual([])
})
