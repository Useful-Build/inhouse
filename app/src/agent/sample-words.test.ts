// What the demo's sample data may say. It shows only what the product can do, so no sentence
// in it drafts, sends or approves an act the product can't take (a purchase order, an email, a ticket reply, a PDF to a
// supplier), and no word names a stage (as e2e/real/no-stages.spec.ts for the product). Ways it could break, written first:
//  1. a sample sentence says an email, a PO or a ticket reply was drafted, sent or approved;
//  2. a skill, a routine, a tool, a Library file, an Activity row or the bell promises such a draft on Approvals;
//  3. a stage word ("Watch", "Act", "Run", "stage") is shown.
// The data's own notes (`note`, `fieldGuide`, `usedBy`) and the patterns that match what a person types (`match`) are not shown.
import { describe, expect, test } from 'vitest'
import actions from '@sample/actions.json'
import activity from '@sample/activity.json'
import chatScript from '@sample/chat-script.json'
import seedThread from '@sample/seed-thread.json'
import chats from '@sample/chats.json'
import fixes from '@sample/fixes.json'
import help from '@sample/help.json'
import library from '@sample/library.json'
import memory from '@sample/memory.json'
import notifications from '@sample/notifications.json'
import people from '@sample/people-and-rules.json'
import problems from '@sample/problems.json'
import routines from '@sample/routines.json'
import skillBodies from '@sample/skill-bodies.json'
import skills from '@sample/skills.json'
import tools from '@sample/tools.json'
import traces from '@sample/traces.json'
import { operationEntry } from '../../server/outbox/operations/index.ts'

const FILES: Record<string, unknown> = { actions, activity, 'chat-script': chatScript, 'seed-thread': seedThread, chats, help, library, memory, notifications, 'people-and-rules': people, problems, routines, 'skill-bodies': skillBodies, skills, tools }
const UNSHOWN = new Set(['note', 'fieldGuide', 'usedBy', 'match', 'trace'])

/** Every string a screen can show, with where it is. */
function strings(v: unknown, path: string, out: [string, string][] = []): [string, string][] {
  if (typeof v === 'string') out.push([path, v])
  else if (Array.isArray(v)) v.forEach((x, i) => strings(x, `${path}[${i}]`, out))
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) if (!UNSHOWN.has(k)) strings(x, `${path}.${k}`, out)
  return out
}
const ALL = Object.entries(FILES).flatMap(([name, v]) => strings(v, name))

/** An act the product can't take, as a sentence would say it was drafted, sent or approved. */
const REMOVED_ACTS: [string, RegExp][] = [
  ['a drafted email, PO, chase or ticket reply', /\bdraft(s|ed|ing)?\b[^.]{0,40}\b(purchase order|PO\b|reorders?|chase|e-?mail|repl(y|ies)|ticket)/i],
  ['a PO or a note sent to a supplier', /\b(sent|went|goes|send) to (Kestrel|Mei)\b|purchase order went|\bChase sent\b|\bChased Kestrel\b|\bAsked ShipBob\b/i],
  ['a purchase order as a PDF', /purchase orders? as a PDF/i],
  ['customer or supplier emails sent by the agent', /\b(customer|supplier) e-?mails? (wait|still wait|go|are sent)\b|\bemailed\b|\bEmails sent\b|\bwrite (a|an) (short, polite )?e-?mail\b/i],
  ['a draft on Approvals that is not a Shopify change or a Slack post', /\b(email|reply|purchase order|PO)\b[^.]{0,30}\bon Approvals\b|\bin Approvals\b/i],
]
const STAGE_NAME = /\b(Watch|Act|Run)\b(?! now)/
const STAGE_WORD = /\bstages?\b/i

type ActRow = { text: string; result?: string; by?: { text: string } }
type Problem = { id: string; draft: { lines: unknown[]; body?: string; items?: unknown[] } } & Record<string, unknown>
const PROBLEMS = (problems as unknown as { problems: Problem[] }).problems
const isDraft = (p: Problem) => p.draft.lines.length > 0 || !!p.draft.body || !!p.draft.items?.length
/** Run-only fields: what the agent did by itself, what waited and the sentences for a handled problem. */
const RUN_FIELDS = ['done', 'wait', 'partial', 'partialShort', 'runDoneText', 'isDraft']

describe('the sample data shows only what the product can do', () => {
  test('there are strings to check', () => expect(ALL.length).toBeGreaterThan(1000))
  for (const [what, re] of REMOVED_ACTS) {
    test(`no sentence says ${what}`, () => {
      expect(ALL.filter(([, s]) => re.test(s)).map(([p, s]) => `${p}: ${s.slice(0, 120)}`)).toEqual([])
    })
  }
  test('a finding (a problem with no draft) carries no Run-only field that names an act: what it did, what waits, a draft flag (issue 751)', () => {
    for (const p of PROBLEMS.filter(x => !isDraft(x))) expect(RUN_FIELDS.filter(k => k in p), p.id).toEqual([])
  })
  test("the Library's Approvals place holds only what a real draft made: no purchase order, and every file's problem has a draft", () => {
    const files = (library as { files: { id: string; place: string; madeByAgent?: boolean; doc?: { tag?: string }; link?: { to: string; id?: string } }[] }).files
    expect(files.filter(f => f.madeByAgent && f.doc?.tag === 'Purchase order').map(f => f.id)).toEqual([])
    for (const f of files.filter(x => x.place === 'approvals' || x.link?.to === 'approval')) {
      const p = PROBLEMS.find(x => x.id === f.link?.id)
      expect(p && isDraft(p), `${f.id} links to ${String(f.link?.id)}, which has no draft`).toBe(true)
    }
  })
  // Only an Admin may approve what the server's operation marks `memberMay: false` (a refund: shopify-refund-create.ts), so no
  // Activity row or bell line says a Member approved one.
  test('every approval of a refund in Activity or the bell names an Admin', () => {
    const admins = new Set((people as { members: { name: string; role: string }[] }).members.filter(m => m.role === 'Admin').map(m => m.name))
    const rows = [...(activity as { today: ActRow[] }).today, ...(activity as { earlier: ActRow[] }).earlier]
    const refunds = rows.filter(r => /refund/i.test(`${r.text} ${r.result ?? ''}`) && /approved by/.test(r.by?.text ?? ''))
    expect(refunds.length, 'there is a refund approval to check').toBeGreaterThan(0)
    for (const r of refunds) expect(admins.has(/approved by ([^,.]+?) at/.exec(r.by!.text)?.[1] ?? ''), r.text).toBe(true)
    const bell = (notifications as { notifications: { text?: string; who: string }[] }).notifications.filter(n => /approved/i.test(n.text ?? '') && /refund/i.test(n.text ?? ''))
    expect(bell.length, 'there is a refund notice to check').toBeGreaterThan(0)
    for (const n of bell) expect(admins.has(n.who), n.text).toBe(true)
  })
  // The server's operation table is the one source of who may approve what: `memberMay: false` means only an Admin may
  // approve. Every operation the sample data names must be in that table, and every Activity change row or approved bell
  // notice must name an approver whose role may approve the operation it is about.
  test('every approval names someone whose role may approve its operation, and every operation the sample data names exists', () => {
    type Person = { name: string; role: string }
    type ChangeRow = { text: string; result?: string; who: string; by?: { text: string }; kind?: string }
    const members = new Map((people as { members: Person[] }).members.map(m => [m.name, m]))
    const about = [{ what: /\brefund\b/i, operation: 'shopify.refund.create' }] as const
    const operationOf = (where: string, text: string) => {
      const matches = about.filter(x => x.what.test(text))
      expect(matches, `${where}: no known operation for "${text.slice(0, 80)}"`).toHaveLength(1)
      const entry = operationEntry(matches[0]!.operation)
      expect(entry, `${where}: ${matches[0]!.operation} is not in server/outbox/operations`).not.toBeNull()
      return entry!
    }
    const allowed = (who: string, member: Person | undefined, entry: NonNullable<ReturnType<typeof operationEntry>>) => {
      expect(member, `${who} is not in people-and-rules`).toBeDefined()
      return member!.role === 'Admin' || entry.memberMay
    }

    const rows = [...(activity as { today: ChangeRow[]; earlier: ChangeRow[] }).today, ...(activity as { earlier: ChangeRow[] }).earlier].filter(r => r.kind === 'change')
    expect(rows.length, 'there is an Activity change row to check').toBeGreaterThan(0)
    for (const r of rows) {
      const approved = /approved by (.+?) at /.exec(r.by?.text ?? '')
      const named = /^(\S+) approved$/.exec(r.who)
      expect(named, `${r.text}: names no approver`).not.toBeNull()
      expect(approved, `${r.text}: names no approver`).not.toBeNull()
      const who = approved![1]!
      expect(who.split(' ')[0], r.text).toBe(named![1])
      const entry = operationOf(r.text, `${r.text} ${r.result ?? ''}`)
      expect(allowed(who, members.get(who), entry), `${r.text}: ${who} may not approve ${entry.key}`).toBe(true)
    }

    const approvals = (notifications as { notifications: { text?: string; who: string }[] }).notifications.filter(n => /\bapproved\b/i.test(n.text ?? ''))
    expect(approvals.length, 'there is an approval notice to check').toBeGreaterThan(0)
    for (const n of approvals) {
      const entry = operationOf(n.text ?? '', n.text ?? '')
      expect(allowed(n.who, members.get(n.who), entry), `${n.text}: ${n.who} may not approve ${entry.key}`).toBe(true)
    }

    const namedOperations: [string, string][] = []
    const collect = (v: unknown, path: string): void => {
      if (Array.isArray(v)) v.forEach((x, i) => collect(x, `${path}[${i}]`))
      else if (v && typeof v === 'object') {
        for (const [k, x] of Object.entries(v)) {
          if (k === 'operation' && typeof x === 'string') namedOperations.push([`${path}.${k}`, x])
          else collect(x, `${path}.${k}`)
        }
      }
    }
    for (const [name, v] of Object.entries({ actions, fixes })) {
      collect(v, name)
      if (name === 'actions') for (const key of Object.keys((v as { operations: Record<string, unknown> }).operations)) namedOperations.push([`${name}.operations.${key}`, key])
    }
    expect(namedOperations.length).toBeGreaterThan(0)
    for (const [where, op] of namedOperations) expect(operationEntry(op), `${where}: ${op} is not in server/outbox/operations`).not.toBeNull()
  })
  test("the Kestrel answer and its steps read only a tool the demo connects, never an email the product can't read", () => {
    const connected = new Set((tools as { connected: string[] }).connected)
    const answer = (chats as { chats: { id: string; turns: { agent?: { text?: string }[] }[] }[] }).chats.find(c => c.id === 'kestrel')!
    expect(JSON.stringify(answer)).not.toMatch(/e-?mail/i)
    const steps = (traces as unknown as { traces: Record<string, { steps: { label: string; kind: string }[] }> }).traces.kestrel.steps
    const names = new Set([...connected].map(k => k.replace(/-/g, ' ')))
    const read = steps.filter(s => s.kind === 'tool').map(s => s.label.split(' · ')[0]).filter(n => n !== 'Library')
    expect(read.length).toBeGreaterThan(0)
    for (const n of read) expect(names.has(n.toLowerCase()), n).toBe(true)
  })
  test('every tool a card or its steps read is one the demo connects', () => {
    const connected = new Set((tools as { connected: string[] }).connected)
    expect([...ALL, ...strings(traces, 'traces')].filter(([, s]) => /\b(PO|purchase order) sheet\b/i.test(s)).map(([p, s]) => `${p}: ${s}`)).toEqual([])
    const stock = (problems as { problems: { id: string; logos: string[]; sources: { logo?: string; name: string }[] }[] }).problems.filter(p => ['stock', 'po'].includes(p.id))
    expect(stock).toHaveLength(2)
    for (const p of stock) {
      // A source without its own logo would show all of the card's, so each names one the card carries.
      for (const s of p.sources) expect(p.logos, `${p.id}: ${s.name}`).toContain(s.logo)
      // The morning check, which found these cards, reads only these three.
      for (const k of p.logos) expect(connected.has(k) && ['shopify', 'shipbob', 'gorgias'].includes(k), k).toBe(true)
    }
  })
  test('no step says it still waits: an answered card leaves its finished steps as they were', () => {
    const steps = Object.values((traces as unknown as { traces: Record<string, { steps: { label: string; detail?: string }[] }> }).traces).flatMap(t => t.steps)
    expect(steps.filter(s => /\bwaits for\b/i.test(`${s.label} ${s.detail ?? ''}`))).toEqual([])
  })
  test('every Morning check row in Activity runs at the routine\'s time and says its schedule; the Amazon payout check keeps its own', () => {
    type Row = { at: string; why: string; text: string }
    const rows = [...(activity as { today: Row[] }).today, ...(activity as { earlier: Row[] }).earlier]
    const routine = (name: string) => (routines as { routines: { name: string; time?: string; times?: string[] }[] }).routines.find(r => r.name === name)!
    const morning = rows.filter(r => r.text.startsWith('Morning check'))
    expect(morning.length).toBeGreaterThan(0)
    for (const r of morning) {
      expect(r.at.endsWith(routine('Morning check').times?.[0] ?? routine('Morning check').time!), r.text).toBe(true)
      expect(r.why).toBe(morning[0]!.why)
    }
    for (const r of rows.filter(r => r.text.startsWith('Amazon payout check'))) expect(r.at.endsWith(routine('Amazon payout check').time!), r.text).toBe(true)
  })
  test('no word names a stage', () => {
    expect(ALL.filter(([, s]) => STAGE_NAME.test(s) || STAGE_WORD.test(s)).map(([p, s]) => `${p}: ${s.slice(0, 120)}`)).toEqual([])
  })
})
