// What a socket hears when it opens: the lists the object told in the last 30 seconds (sockets.ts `live_recent`), because a
// page reads its lists a moment before its socket is listening. Ways it can fail: a change in that gap is never heard
// (the first open says nothing); a quiet team is told something anyway (every load would read its lists twice); a person
// list reaches someone else; the record lives only in memory and an object that slept forgets it.
import { expect, it } from 'vitest'
import { MEMBER, OTHER, SEC, T0, inAgent } from '../../testing/brand-agent/core-harness.ts'
import type { SocketPrincipal } from './sockets.ts'
import { createAgentTables } from './schema.ts'

const owner: SocketPrincipal = { kind: 'person', memberId: MEMBER, role: 'member', expMs: T0 + 2 * 60 * 60_000 }
const other: SocketPrincipal = { ...owner, memberId: OTHER }

it('a socket that opens within 30 seconds of a change hears of it once: the shared lists, and its own person lists only', () => inAgent(async h => {
  h.hub.changed(['routines', 'chat', 'members'], MEMBER)
  h.hub.changed(['personal'], OTHER)
  h.clock.now += 29 * SEC
  const mine = h.connect(owner).ws!
  const theirs = h.connect(other).ws!
  expect(mine.notices).toEqual([{ type: 'changed', lists: ['members', 'routines', 'chat'] }])
  expect(theirs.notices).toEqual([{ type: 'changed', lists: ['members', 'routines', 'personal'] }])
}))

it('a quiet team tells a new socket nothing; a change older than 30 seconds is forgotten, and one inside it survives the object sleeping', () => inAgent(async h => {
  expect(h.connect(owner).ws!.notices).toEqual([])
  h.hub.changed(['library'], null)
  h.clock.now += 31 * SEC
  expect(h.connect(owner).ws!.notices).toEqual([])
  h.hub.changed(['library'], null)
  // The record is in the object's storage, not its memory: tables made again over the same rows keep it.
  createAgentTables(h.sql)
  h.clock.now += 5 * SEC
  expect(h.connect(other).ws!.notices).toEqual([{ type: 'changed', lists: ['library'] }])
}))
