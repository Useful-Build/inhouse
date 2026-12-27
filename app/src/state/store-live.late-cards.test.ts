import { beforeEach, describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import { runs } from '../../shared/testing/prop-runs'

type Listener = (chats?: readonly string[]) => void
let approvals: Listener[] = []
vi.mock('../agent', () => ({
  agent: { onChanged: (_lists: readonly string[], l: Listener) => { approvals.push(l); return () => undefined } },
}))
vi.mock('../report-error', () => ({ reportError: vi.fn() }))

import { lateCards } from './store-live'

beforeEach(() => { approvals = [] })

const LOADED = ['c1', 'c2', 'c3', 'c4']
/** `lateCards` on a set of loaded threads: which of them an approvals notice (with the chats it names, or none named) leaves stale. */
function rig(running: readonly string[] = []) {
  const stale: string[][] = []
  const cards = lateCards(id => running.includes(id), which => { stale.push(LOADED.filter(which)) })
  const notice = (chats?: readonly string[]) => { for (const l of approvals) l(chats) }
  return { cards, notice, stale }
}

describe('an approvals notice and the loaded threads', () => {
  it('re-reads only the chats it names', () => {
    const t = rig()
    t.notice(['c2', 'c4'])
    expect(t.stale).toEqual([['c2', 'c4']])
  })

  it('re-reads every loaded chat when it names none (an older server, a catch-up after a gap)', () => {
    const t = rig()
    t.notice()
    expect(t.stale).toEqual([LOADED])
  })

  it('re-reads no loaded chat when it names a chat that is not loaded', () => {
    const t = rig()
    t.notice(['elsewhere'])
    expect(t.stale).toEqual([[]])
  })

  it('leaves a named chat whose run is being written until that run ends, and then reads it once', () => {
    const t = rig(['c2'])
    t.notice(['c2', 'c3'])
    expect(t.stale).toEqual([['c3']])
    t.cards.runEnded('c2')
    expect(t.stale).toEqual([['c3'], ['c2']])
    t.cards.runEnded('c2')
    expect(t.stale).toHaveLength(2)
  })

  it('does not hold a running chat the notice did not name', () => {
    const t = rig(['c2'])
    t.notice(['c3'])
    t.cards.runEnded('c2')
    expect(t.stale).toEqual([['c3']])
  })

  it('property: exactly the loaded chats named (all when none are named), less the running ones, are read', () => {
    fc.assert(fc.property(
      fc.option(fc.subarray([...LOADED, 'elsewhere']), { nil: undefined }),
      fc.subarray(LOADED),
      (named, running) => {
        approvals = []
        const t = rig(running)
        t.notice(named)
        const want = LOADED.filter(id => (named === undefined || named.includes(id)) && !running.includes(id))
        expect(t.stale).toEqual([want])
      },
    ), { numRuns: runs('default') })
  })
})
