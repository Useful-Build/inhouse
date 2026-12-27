// The Memory and Team memory pages over HTTP: route 43 reads both lists, routes
// 44 and 45 forget a line or undo that. No zod here (the entry's size budget, schemas.ts): the transport parses each
// answer with the lazily loaded schemas, and a body is built from them by the caller's `Contract`.
// The client (client.ts) keeps each line's last `rev` and sends it as `ifRev`; a `conflict` carries
// the line as it is now in `current`.
import type { MemoryData, MemoryLine } from '../../../shared/contract/memory'
import type { ProposalStanding, WaitingMemoryList } from '../../../shared/contract/memory-approvals'
import type { Contract, Transport } from './transport'

/** Route 43: the team's lines (grouped) and the signed-in person's own. */
export const readMemory = (http: Transport): Promise<MemoryData> => http.call({ method: 'GET', path: '/api/memory', schema: 'memory' })

/** Where a line's forget goes: a team line to route 45 (Admins), a person's own to 44. */
export const forgetPath = (key: string, scope: 'brand' | 'person'): string =>
  `/api/memory/${scope === 'brand' ? 'brand' : 'personal'}/${encodeURIComponent(key)}/forgotten`

/** The line `key` names in `data`, with its scope (a team line is `brand`), or null. */
export function findMemoryLine(data: MemoryData, key: string): { line: MemoryLine; scope: 'brand' | 'person' } | null {
  for (const g of data.team) {
    const line = g.lines.find(l => l.key === key)
    if (line) return { line, scope: 'brand' }
  }
  const own = data.personal.find(l => l.key === key)
  return own ? { line: own, scope: 'person' } : null
}

/**
 * `read` keeping any line `held` already has at a newer revision: a Retry read that crossed a save may carry an older
 * revision of a line already answered here.
 */
export function newerMemory(held: MemoryData, read: MemoryData): MemoryData {
  const newest = (l: MemoryLine) => { const had = findMemoryLine(held, l.key)?.line; return had && had.rev > l.rev ? had : l }
  return { team: read.team.map(g => ({ ...g, lines: g.lines.map(newest) })), personal: read.personal.map(newest) }
}

/**
 * The marks on forgotten lines (`state.forgot`) that still hold once `data` is read: the server lists no forgotten line,
 * so one it lists was brought back elsewhere, unless its forget is still being saved (`saving`): that answer settles it.
 * The very same object when every mark stays, so nothing re-renders for it.
 */
export function stillForgotten(forgot: Record<string, true>, data: MemoryData, saving: (key: string) => boolean): Record<string, true> {
  const back = Object.keys(forgot).filter(key => { const found = findMemoryLine(data, key); return found !== null && !found.line.forgotten && !saving(key) })
  return back.length === 0 ? forgot : Object.fromEntries(Object.entries(forgot).filter(([key]) => !back.includes(key)))
}

/**
 * Routes 44 and 45: forgets the line (`forgotten: true`) or undoes that, at the rev last read. Answers the line as the
 * server holds it after the write; rejects with the transport's `AgentError` (a conflict carries `current`).
 */
export function forgetMemoryLine(http: Transport, k: Contract, line: { key: string; rev: number }, scope: 'brand' | 'person', forgotten: boolean): Promise<MemoryLine> {
  return http.call({
    method: 'PUT', path: forgetPath(line.key, scope), schema: 'memoryLine',
    json: k.BODIES.memoryForget.parse({ forgotten, ifRev: line.rev }),
  })
}

/** Route 77: the team facts waiting for an OK, newest first (Admins). */
export const readWaitingMemory = (http: Transport): Promise<WaitingMemoryList> =>
  http.call({ method: 'GET', path: '/api/memory/waiting', schema: 'waitingMemory' })

/** Route 188: how the proposal a team fact held at `rev` stands. */
export const readProposal = (http: Transport, key: string, rev: number): Promise<ProposalStanding> =>
  http.call({ method: 'GET', path: `/api/memory/brand/${encodeURIComponent(key)}/proposals/${rev}`, schema: 'proposalStanding' })

/**
 * Route 78: approves (`true`) or rejects what waits on a team fact at the rev it was drawn with, naming what that was. Answers the line as the server holds
 * it after the write; rejects with the transport's `AgentError` (a conflict carries `current`).
 */
export function reviewMemoryLine(http: Transport, k: Contract, line: Pick<MemoryLine, 'key' | 'rev' | 'proposed' | 'retiring'>, approved: boolean): Promise<MemoryLine> {
  return http.call({
    method: 'PUT', path: `/api/memory/brand/${encodeURIComponent(line.key)}/approved`, schema: 'memoryLine',
    json: k.BODIES.memoryApprove.parse({
      approved, ifRev: line.rev, ...(line.retiring === true ? { proposal: 'retire' } : line.proposed !== undefined ? { proposal: 'change' } : {}),
    }),
  })
}

/**
 * Whether a conflict's `current` already shows the decision sent at `ifRev`: an earlier send landed and its answer was
 * lost, so it counts as done. The line is one rev on, nothing waits on it, and it is as that decision leaves it: a new
 * rule approved counts and one rejected is forgotten (an admin's forget at that rev reads as done too); a change
 * approved has its new words and one rejected the old; a rule is retired, or still counts. `asked`: what waited.
 */
export const reviewLanded = (current: MemoryLine, ifRev: number, approved: boolean, asked: Pick<MemoryLine, 'text' | 'proposed' | 'retiring'> | null = null): boolean => {
  if (current.rev !== ifRev + 1 || current.waiting === true) return false
  const gone = current.forgotten === true
  if (asked?.retiring === true) return gone === approved
  if (asked?.proposed !== undefined) return !gone && current.text === (approved ? asked.proposed : asked.text)
  return gone !== approved
}
