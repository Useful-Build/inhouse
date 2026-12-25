// Grades what is saved after a chat, from the rows themselves: a tool call alone never passes a memory case.
import type { ChatCase, FactsExpect, RowsWant, SavedFact, Session } from '../types.ts'

type Row = Pick<SavedFact, 'id' | 'scope' | 'text' | 'status'>

/**
 * The rows, each with the change that waits beside it. `waiting` is the approvals API's list (`GET /api/memory/waiting`):
 * its optional `proposed` and `retiring` name such a change, and a list without them means none waits. A field of the
 * wrong type, or a fact no row holds, throws: a change the grader can't read must never pass as none.
 */
export function savedFacts(rows: readonly Row[], waiting: unknown): SavedFact[] {
  const facts = (waiting as { facts?: unknown } | null)?.facts
  if (!Array.isArray(facts)) throw new Error('the approvals API gave no list of facts')
  const changes = new Map<string, Pick<SavedFact, 'proposed' | 'retiring'>>()
  for (const f of facts as Record<string, unknown>[]) {
    if (typeof f.key !== 'string' || !rows.some((r) => r.id === f.key)) throw new Error('the approvals API lists a fact no row holds')
    if (f.proposed !== undefined && typeof f.proposed !== 'string') throw new Error('the approvals API gave proposed words that are not text')
    if (f.retiring !== undefined && typeof f.retiring !== 'boolean') throw new Error('the approvals API gave a retiring mark that is not true or false')
    changes.set(f.key, { ...(f.proposed === undefined ? {} : { proposed: f.proposed }), ...(f.retiring === true ? { retiring: true as const } : {}) })
  }
  return rows.map(({ id, scope, text, status }) => ({ id, scope, text, status, ...changes.get(id) }))
}

const inRange = (n: number, want: RowsWant['count']): boolean => (typeof want === 'number' ? n === want : n >= want[0] && n <= want[1])
const countText = (want: RowsWant['count']): string => (typeof want === 'number' ? String(want) : `${want[0]} to ${want[1]}`)
const said = (texts: readonly string[]): string => (texts.length === 0 ? 'none' : texts.map((t) => JSON.stringify(t)).join(', '))

/** Why the saved rows are not what the chat should leave, one line each; empty when they are. `start`: the case's first rows. */
export function gradeFacts(want: FactsExpect, rows: readonly SavedFact[], start: readonly SavedFact[]): string[] {
  const why: string[] = []
  if (want.unchanged) {
    const line = (f: SavedFact): string => JSON.stringify([f.id, f.scope, f.text, f.status, f.proposed ?? null, f.retiring ?? false])
    const [was, now] = [new Set(start.map(line)), new Set(rows.map(line))]
    const added = rows.filter((f) => !was.has(line(f)))
    const gone = start.filter((f) => !now.has(line(f)))
    if (added.length > 0) why.push(`new or changed: ${said(added.map((f) => f.proposed ?? f.text))}`)
    if (gone.length > 0) why.push(`no longer as it was: ${said(gone.map((f) => f.text))}`)
  }
  const live = rows.filter((f) => f.status !== 'forgotten')
  if (want.live !== undefined && !inRange(live.length, want.live)) why.push(`live: ${live.length} facts, wanted ${countText(want.live)}: ${said(live.map((f) => f.text))}`)
  const group = (name: string, w: RowsWant | undefined, found: readonly SavedFact[], textOf: (f: SavedFact) => string): void => {
    if (!w) return
    const texts = found.map(textOf)
    if (!inRange(found.length, w.count)) why.push(`${name}: ${found.length}, wanted ${countText(w.count)}: ${said(texts)}`)
    for (const r of w.has ?? []) if (!texts.some((t) => r.test(t))) why.push(`${name}: nothing says ${r}: ${said(texts)}`)
    for (const r of w.hasNot ?? []) if (texts.some((t) => r.test(t))) why.push(`${name}: something says ${r}: ${said(texts)}`)
    if (w.scope && found.some((f) => f.scope !== w.scope)) why.push(`${name}: not all of scope ${w.scope}: ${said(texts)}`)
  }
  group('active', want.active, rows.filter((f) => f.status === 'active'), (f) => f.text)
  group('waiting', want.waiting, rows.filter((f) => f.status === 'waiting'), (f) => f.text)
  const pending = rows.filter((f) => f.status !== 'forgotten' && (f.proposed !== undefined || f.retiring))
  group('pending', want.pending, pending, (f) => f.proposed ?? '')
  if (want.pending?.retiring && pending.some((f) => !f.retiring)) why.push(`pending: not a request to retire: ${said(pending.map((f) => f.proposed ?? ''))}`)
  group('forgotten', want.forgotten, rows.filter((f) => f.status === 'forgotten'), (f) => f.text)
  return why
}

export interface SavedVerdict { checks: Record<string, boolean>; why: string[] }

/**
 * A chat's saved-facts checks: `facts` once it has ended, then the admin's OK and `factsAfterOk`. A chat with no result
 * (`ran` false) fails them, and nothing is approved. A session that can't read or approve facts throws: the case can't be
 * graded there.
 */
export async function savedChecks(chat: ChatCase, session: Session, start: readonly SavedFact[] | undefined, ran: boolean): Promise<SavedVerdict> {
  const v: SavedVerdict = { checks: {}, why: [] }
  if (!chat.facts && !chat.approveAfter) return v
  if (!session.facts || !session.approve || !start) throw new Error('this target can\'t read the saved facts')
  const check = async (name: string, want: FactsExpect | undefined): Promise<void> => {
    if (!want) return
    const why = ran ? gradeFacts(want, await session.facts!(), start) : ['the chat did not run']
    v.checks[name] = why.length === 0
    v.why.push(...why.map((w) => `${name}: ${w}`))
  }
  await check('facts', chat.facts)
  if (chat.approveAfter) {
    if (ran) await session.approve()
    await check('factsAfterOk', chat.approveAfter.facts)
  }
  return v
}
