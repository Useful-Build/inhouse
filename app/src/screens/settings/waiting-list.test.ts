// The Team memory page's waiting list. Ways it can fail, written first:
//  1. a refused read (403) shows a section, or a failed read shows none (or no Retry);
//  2. a conflict's toast ignores what `current` says: someone else approved it (and memory isn't read, so the rule is in
//     neither list), rejected it, or changed its wording;
//  3. an approve whose answer was dropped (not a conflict) leaves memory unread, so an approved rule vanishes from both lists;
//  4. a decided row stays until the re-read, or `deciding` clears before the re-read answers;
//  5. a read that started before a decision settled answers after it and brings the decided fact back as a ghost row
//     with its old rev;
//  6. a second click on a row whose decision is on its way sends a second decision;
//  7. a read puts other words under a row already shown with no mark, moves the row, or lets a press approve them unseen.
// Every promise is a deferred the test settles, so the order is the test's, not the event loop's.
import { describe, expect, it, vi } from 'vitest'
import { AgentError } from '../../agent/types'
import type { WaitingMemory } from '../../agent/types'
import { waitingList } from './waiting-list'

const fact = (key: string, rev = 2, text = `Rule ${key}`): WaitingMemory => ({ key, text, source: 'Priya told your Inhouse agent in a task', rev, scope: 'brand', waiting: true, kind: 'memory' })

function deferred<T>() {
  let resolve!: (v: T) => void, reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
const flush = () => new Promise<void>(r => setTimeout(r, 0))

function harness() {
  const reads: ReturnType<typeof deferred<WaitingMemory[]>>[] = []
  const decisions: { key: string; rev: number; approved: boolean; d: ReturnType<typeof deferred<void>> }[] = []
  const toasts: string[] = []
  const counts: string[] = []
  let memoryReads = 0
  const list = waitingList({
    waitingMemory: () => { const d = deferred<WaitingMemory[]>(); reads.push(d); return d.promise },
    reviewMemory: (key, rev, approved) => { const d = deferred<void>(); decisions.push({ key, rev, approved, d }); return d.promise },
    refreshMemory: async () => { memoryReads++ },
    toast: text => { toasts.push(text) },
    counts: key => { counts.push(key) },
  })
  return { list, reads, decisions, toasts, counts, memoryReads: () => memoryReads }
}
const conflict = (current: Record<string, unknown>) => new AgentError('conflict', 'Someone changed this.', { current })

describe('reading the list (failure 1)', () => {
  it('ready with the facts; a 403 is refused (no section); anything else is failed, and Retry reads again', async () => {
    const h = harness()
    expect(h.list.get().status).toBe('unread')
    void h.list.read(); h.reads[0].resolve([fact('a')]); await flush()
    expect(h.list.get()).toMatchObject({ status: 'ready', facts: [fact('a')] })
    void h.list.read(); h.reads[1].reject(new AgentError('forbidden', 'No.')); await flush()
    expect(h.list.get().status).toBe('refused')
    void h.list.read(); h.reads[2].reject(new AgentError('unavailable', 'Down.')); await flush()
    expect(h.list.get().status).toBe('failed')
    // An answer that failed the contract (a person or active fact on route 77) rejects with `unknown`: failed, with Retry.
    void h.list.read(); h.reads[3].reject(new AgentError('unknown', 'Something went wrong.')); await flush()
    expect(h.list.get().status).toBe('failed')
    void h.list.read(); h.reads[4].resolve([]); await flush()
    expect(h.list.get()).toMatchObject({ status: 'ready', facts: [] })
  })
})

describe('the list changed elsewhere', () => {
  it('reads again behind the page: a failed read leaves the facts shown, a 403 still closes the section, and nothing says "reading"', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const h = harness()
    void h.list.read(); h.reads[0].resolve([fact('a')]); await flush()
    void h.list.changed()
    expect(h.list.get().reading).toBe(false)
    h.reads[1].reject(new AgentError('unavailable', 'Down.')); await flush()
    expect(h.list.get()).toMatchObject({ status: 'ready', facts: [fact('a')], reading: false })
    expect(warn).toHaveBeenCalledTimes(1)
    void h.list.changed(); h.reads[2].resolve([fact('a'), fact('b')]); await flush()
    expect(h.list.get()).toMatchObject({ status: 'ready', facts: [fact('a'), fact('b')] })
    // No longer an Admin: the section goes, whatever it showed.
    void h.list.changed(); h.reads[3].reject(new AgentError('forbidden', 'No.')); await flush()
    expect(h.list.get()).toMatchObject({ status: 'refused', facts: [] })
    warn.mockRestore()
  })
  it('before any list is shown (a failed first read), a change reads as Retry does', async () => {
    const h = harness()
    void h.list.read(); h.reads[0].reject(new AgentError('unavailable', 'Down.')); await flush()
    void h.list.changed()
    expect(h.list.get().reading).toBe(true)
    h.reads[1].reject(new AgentError('unavailable', 'Down.')); await flush()
    expect(h.list.get().status).toBe('failed')
  })
})

describe('a decision settles (failures 2 to 4)', () => {
  async function ready(...facts: WaitingMemory[]) {
    const h = harness()
    void h.list.read(); h.reads[0].resolve(facts); await flush()
    return h
  }

  it('approved: told, the row goes at once, deciding stays until the re-read answers', async () => {
    const h = await ready(fact('a'), fact('b'))
    h.list.decide('a', 2, true)
    expect(h.list.get().deciding.has('a')).toBe(true)
    h.decisions[0].d.resolve(); await flush()
    expect(h.toasts).toEqual(['Approved. Inhouse uses it in every task from now on.'])
    expect(h.counts).toEqual(['a'])
    expect(h.list.get().facts.map(f => f.key)).toEqual(['b'])
    expect(h.list.get().deciding.has('a')).toBe(true)
    h.reads[1].resolve([fact('b')]); await flush()
    expect(h.list.get().deciding.has('a')).toBe(false)
  })

  it('rejected: told; memory isn\'t read', async () => {
    const h = await ready(fact('a'))
    h.list.decide('a', 2, false)
    h.decisions[0].d.resolve(); await flush()
    expect(h.toasts).toEqual(["Rejected. Inhouse won't use it."])
    expect(h.counts).toEqual([])
    expect(h.memoryReads()).toBe(0)
  })

  it('a conflict says what current is: approved already (and memory is read), rejected already, or the new wording', async () => {
    const cases: [Record<string, unknown>, string, number][] = [
      [{ key: 'a', text: 'Rule a', rev: 3 }, 'Someone approved this already. Inhouse uses it.', 1],
      [{ key: 'a', text: 'Rule a', rev: 3, forgotten: true }, 'It was rejected or taken back already.', 0],
      [{ key: 'a', text: 'Ship by courier', rev: 3, waiting: true }, 'Someone changed this. It\'s now "Ship by courier".', 0],
    ]
    for (const [current, words, reads] of cases) {
      const h = await ready(fact('a'))
      h.list.decide('a', 2, false)
      h.decisions[0].d.reject(conflict(current)); await flush()
      expect(h.toasts, words).toEqual([words])
      expect(h.memoryReads(), words).toBe(reads)
      expect(h.list.get().facts, words).toEqual([])
      h.reads[1].resolve(current.waiting ? [fact('a', 3, 'Ship by courier')] : []); await flush()
      expect(h.list.get().deciding.size, words).toBe(0)
    }
  })

  it('a change or a retirement: the words say what the agent does from now on, and a conflict what became of it', async () => {
    const change = { ...fact('a'), proposed: 'Rule b' }
    const retire = { ...fact('a'), retiring: true as const }
    for (const [f, approved, words] of [
      [change, true, 'Approved. Inhouse uses it in every task from now on.'], [change, false, 'Kept as it was.'],
      [retire, true, "Forgotten. Inhouse won't use it any more."], [retire, false, 'Kept as it was.'],
    ] as const) {
      const h = await ready(f)
      h.list.decide('a', 2, approved)
      h.decisions[0].d.resolve(); await flush()
      expect(h.toasts).toEqual([words])
    }
    for (const [f, current, words] of [
      [change, { text: 'Rule a', rev: 3 }, 'It was rejected or taken back already.'],
      [change, { text: 'Rule b', rev: 3 }, 'Someone approved this already. Inhouse uses it.'],
      [change, { text: 'Rule a', proposed: 'Rule c', rev: 3, waiting: true }, 'Someone changed this. It\'s now "Rule c".'],
      [retire, { text: 'Rule a', rev: 3, forgotten: true }, 'This rule is retired already.'],
      [retire, { text: 'Rule a', rev: 3 }, 'It was rejected or taken back already.'],
      [change, { text: 'Rule a', retiring: true, rev: 3, waiting: true }, 'Someone changed this. It has been updated.'],
    ] as const) {
      const h = await ready(f)
      h.list.decide('a', 2, true)
      h.decisions[0].d.reject(conflict({ key: 'a', ...current })); await flush()
      expect(h.toasts).toEqual([words])
    }
  })

  it('an approve that failed some other way (a dropped reply) still reads memory; a reject\'s does not', async () => {
    const h = await ready(fact('a'), fact('b'))
    h.list.decide('a', 2, true)
    h.decisions[0].d.reject(new AgentError('offline', 'Offline.')); await flush()
    expect(h.memoryReads()).toBe(1)
    // The outcome isn't known: the row stays until the re-read says, and the page adds no toast (the client told once).
    expect(h.list.get().facts.map(f => f.key)).toEqual(['a', 'b'])
    expect(h.list.get().deciding.has('a')).toBe(true)
    expect(h.toasts).toEqual([])
    h.reads[1].resolve([fact('b')]); await flush()
    expect(h.list.get().facts.map(f => f.key)).toEqual(['b'])
    expect(h.list.get().deciding.has('a')).toBe(false)
    h.list.decide('b', 2, false)
    h.decisions[1].d.reject(new AgentError('offline', 'Offline.')); await flush()
    expect(h.memoryReads()).toBe(1)
    expect(h.list.get().facts.map(f => f.key)).toEqual(['b'])
    expect(h.toasts).toEqual([])
  })
})

describe('reading state and reopening (review round 2)', () => {
  it('reading is true while the latest read is out, false once it answers (the Retry row waits on it)', async () => {
    const h = harness()
    void h.list.read()
    expect(h.list.get().reading).toBe(true)
    h.reads[0].reject(new AgentError('unavailable', 'Down.')); await flush()
    expect(h.list.get()).toMatchObject({ status: 'failed', reading: false })
    void h.list.read()
    expect(h.list.get()).toMatchObject({ status: 'failed', reading: true })
    h.reads[1].resolve([fact('a')]); await flush()
    expect(h.list.get()).toMatchObject({ status: 'ready', reading: false })
  })
  it('reopening shows no rows until the fresh read answers (no last list with live buttons)', async () => {
    const h = harness()
    void h.list.read(); h.reads[0].resolve([fact('a', 2)]); await flush()
    void h.list.open()
    expect(h.list.get()).toMatchObject({ status: 'unread', facts: [], reading: true })
    h.reads[1].resolve([fact('a', 3)]); await flush()
    expect(h.list.get()).toMatchObject({ status: 'ready', facts: [fact('a', 3)] })
  })
})

describe('stale reads and double clicks (failures 5 and 6)', () => {
  it('a read started before the decision settled, answering after the re-read, is dropped', async () => {
    const h = harness()
    void h.list.read(); h.reads[0].resolve([fact('a', 2)]); await flush()
    void h.list.read() // reads[1]: started before the decision, still out
    h.list.decide('a', 2, true)
    h.decisions[0].d.resolve(); await flush() // re-read: reads[2]
    h.reads[2].resolve([]); await flush()
    h.reads[1].resolve([fact('a', 2)]); await flush()
    expect(h.list.get().facts).toEqual([])
  })
  it('a second decision on a row on its way sends nothing', async () => {
    const h = harness()
    void h.list.read(); h.reads[0].resolve([fact('a')]); await flush()
    h.list.decide('a', 2, true)
    h.list.decide('a', 2, false)
    expect(h.decisions.map(d => [d.key, d.approved])).toEqual([['a', true]])
  })
  it('a decision goes at the revision its row was drawn with, though the list was read again since', async () => {
    const h = harness()
    void h.list.read(); h.reads[0].resolve([{ ...fact('a', 3), proposed: 'Ship with DPD' }]); await flush()
    void h.list.changed(); h.reads[1].resolve([{ ...fact('a', 4), proposed: 'Ship with Evri' }]); await flush()
    h.list.decide('a', 3, false)
    expect(h.decisions.map(d => [d.key, d.rev, d.approved])).toEqual([['a', 3, false]])
    h.decisions[0].d.reject(conflict({ ...fact('a', 4), proposed: 'Ship with Evri' })); await flush()
    expect(h.toasts).toEqual(['Someone changed this. It\'s now "Ship with Evri".'])
  })
})

describe('a row whose words changed while it was shown (failure 7)', () => {
  const change = (rev: number, proposed: string) => ({ ...fact('a', rev), proposed })
  it.each<[string, WaitingMemory, WaitingMemory, string]>([
    ['a change', change(3, 'Ship with DPD'), change(4, 'Ship with Evri'), 'Someone changed this. It\'s now "Ship with Evri".'],
    ['a new rule', fact('a', 3, 'Ship with DPD'), fact('a', 4, 'Ship with Evri'), 'Someone changed this. It\'s now "Ship with Evri".'],
    ['a change that became a retirement', change(3, 'Ship with DPD'), { ...fact('a', 4), retiring: true }, 'Someone changed this. It has been updated.'],
    ['a retirement that became a change', { ...fact('a', 3), retiring: true }, change(4, 'Ship with Evri'), 'Someone changed this. It\'s now "Ship with Evri".'],
  ])('%s: marked, in its place, and the first press is a conflict that says what it is now; the next one decides', async (_what, before, after, words) => {
    const h = harness()
    void h.list.open(); h.reads[0].resolve([before, fact('b')]); await flush()
    // The server lists the newest first: the changed one, and one more.
    void h.list.changed(); h.reads[1].resolve([fact('c'), fact('b'), after]); await flush()
    expect(h.list.get().facts).toEqual([{ ...after, rev: 3, changed: true }, fact('b'), fact('c')])
    // Read again with nothing new: still marked, still at the revision it was opened at.
    void h.list.changed(); h.reads[2].resolve([fact('c'), fact('b'), after]); await flush()
    const row = h.list.get().facts[0]!
    expect(row).toEqual({ ...after, rev: 3, changed: true })
    h.list.decide('a', row.rev, true)
    expect(h.decisions[0].rev).toBe(3)
    h.decisions[0].d.reject(conflict({ ...after })); await flush()
    expect(h.toasts).toEqual([words])
    h.reads[3].resolve([after, fact('c'), fact('b')]); await flush()
    const again = h.list.get().facts.find(f => f.key === 'a')!
    expect(again).toEqual(after)
    h.list.decide('a', again.rev, true)
    expect(h.decisions[1].rev).toBe(4)
  })
  it('the read after a decision on one row marks another that changed meanwhile', async () => {
    const h = harness()
    void h.list.open(); h.reads[0].resolve([fact('b'), change(3, 'Ship with DPD')]); await flush()
    h.list.decide('b', 2, true); h.decisions[0].d.resolve(); await flush()
    h.reads[1].resolve([change(4, 'Ship with Evri')]); await flush()
    expect(h.list.get().facts).toEqual([{ ...change(4, 'Ship with Evri'), rev: 3, changed: true }])
  })
})
