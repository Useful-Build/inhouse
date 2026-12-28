// The mock's team memory approval. Ways it can fail, written down first:
//  1. someone without `approveMemory` reads the list, or decides a fact (the server refuses both);
//  2. a saved `server.memoryWaiting` isn't read (so specs can't seed waiting facts through the saved state), or an
//     unreadable entry is kept;
//  3. an approved fact doesn't join the team's memory, or a rejected one does;
//  4. the chat that proposed the change shows no card for it, or its card forgets the decision on a reload.
import { describe, expect, it, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const { MockAgent, ME_ID } = await import('./mock')
await (await import('./testing/warm-engine')).warmMockEngine()

const STATE_KEY = 'inhouse.demo.v2'
const line = (n: number, text: string) => ({ key: `mem_mockWaiting${String(n).padStart(11, '0')}`, text, source: 'Priya told your Inhouse agent in a task', rev: 1, scope: 'brand' })
const load = (server: Record<string, unknown>) => {
  store.set(STATE_KEY, JSON.stringify({ server }))
  return new MockAgent()
}
const fresh = () => {
  store.clear()
  return new MockAgent()
}
const errorOf = (p: Promise<unknown>) => p.then(() => 'resolved', (e: unknown) => e)
const teamTexts = (a: InstanceType<typeof MockAgent>) => a.read().memory.team.flatMap(g => g.lines.map(l => l.text))

describe('the mock: team memory approval', () => {
  it('reads waiting facts from the saved server (newest first), dropping unreadable ones', async () => {
    const a = load({ memoryWaiting: [line(1, 'Kestrel wants PDFs'), { key: 'bad' }, line(2, 'Ship by courier')] })
    expect((await a.waitingMemory()).map(f => [f.text, f.waiting, f.kind])).toEqual([['Ship by courier', true, 'memory'], ['Kestrel wants PDFs', true, 'memory']])
  })
  it('approve joins the team memory; reject does not; both leave the list', async () => {
    const a = load({ memoryWaiting: [line(1, 'Kestrel wants PDFs'), line(2, 'Ship by courier')] })
    await a.waitingMemory()
    await a.reviewMemory(line(1, '').key, 1, true)
    await a.reviewMemory(line(2, '').key, 1, false)
    expect(teamTexts(a)).toContain('Kestrel wants PDFs')
    expect(teamTexts(a)).not.toContain('Ship by courier')
    expect(await a.waitingMemory()).toEqual([])
  })
  it('a fresh demo has a change, a new memory and a retirement waiting; the rules count as they are until each is decided', async () => {
    const a = fresh()
    const [change, added, retire] = await a.waitingMemory()
    expect([change, added, retire].map(f => [f.text, f.proposed, f.retiring])).toEqual([
      ['Reorder when a product has under 21 days of stock.', 'Reorder when a product has under 28 days of stock.', undefined],
      ['Wholesale returns go to Dock 4, 218 Harbor Road, not to ShipBob.', undefined, undefined],
      ['The Amazon rate card was last updated on Sep 30.', undefined, true],
    ])
    expect(added.note).toBe('Has contact details')
    const before = teamTexts(a)
    expect(before).toEqual(expect.arrayContaining([change.text, retire.text]))
    expect(before).not.toContain(added.text)
    await a.reviewMemory(change.key, change.rev, true)
    expect(new MockAgent().read().memory.team.flatMap(g => g.lines).find(l => l.key === change.key)?.previous)
      .toMatchObject({ text: change.text, approvedBy: a.me()!.name })
    expect(teamTexts(a)).toEqual(before.map(t => (t === change.text ? change.proposed : t)))
    await a.reviewMemory(retire.key, retire.rev, true)
    expect(a.getSnapshot().forgot).toEqual({ [retire.key]: true })
    expect((await new MockAgent().waitingMemory()).map(f => [f.key, f.note])).toEqual([[added.key, 'Has contact details']])
  })
  it('rejecting a change or a retirement leaves the rules as they were; forgetting a rule takes what waits on it along', async () => {
    const a = fresh()
    const before = teamTexts(a)
    const [change, added, retire] = await a.waitingMemory()
    await a.reviewMemory(change.key, change.rev, false)
    expect((await a.waitingMemory()).map(f => f.key)).toEqual([added.key, retire.key])
    await a.forgetMemory(retire.key, true)
    expect((await a.waitingMemory()).map(f => f.key)).toEqual([added.key])
    expect(teamTexts(a)).toEqual(before)
  })
  it('a decision drawn at an earlier revision is a conflict with what waits now, and nothing moves', async () => {
    const a = load({ memoryWaiting: [{ ...line(1, 'Kestrel wants PDFs'), rev: 3 }] })
    await a.waitingMemory()
    expect(await errorOf(a.reviewMemory(line(1, '').key, 2, true))).toMatchObject({ code: 'conflict', current: { text: 'Kestrel wants PDFs', rev: 3, waiting: true } })
    expect((await a.waitingMemory()).map(f => f.rev)).toEqual([3])
    expect(teamTexts(a)).not.toContain('Kestrel wants PDFs')
  })
  it('someone without approveMemory is refused the list and a decision, and nothing moves', async () => {
    const a = load({ roles: { [ME_ID]: 'member' }, memoryWaiting: [line(1, 'Kestrel wants PDFs')] })
    expect(a.me()?.can.approveMemory).toBe(false)
    expect(await errorOf(a.waitingMemory())).toMatchObject({ code: 'forbidden', message: 'Only admins can see what waits for approval.' })
    expect(await errorOf(a.reviewMemory(line(1, '').key, 1, true))).toMatchObject({ code: 'forbidden', message: 'Only admins can decide on what waits for approval.' })
    expect(teamTexts(a)).not.toContain('Kestrel wants PDFs')
    const admin = load({ memoryWaiting: [line(1, 'Kestrel wants PDFs')] })
    expect((await admin.waitingMemory()).map(f => f.text)).toEqual(['Kestrel wants PDFs'])
  })
  it('the chat that proposed the change holds its card, and how it stands survives a reload', async () => {
    const a = fresh()
    const ruleIn = async (x: InstanceType<typeof MockAgent>) => (await x.getChat('friday')).messages.flatMap(m => (m.role === 'agent' && m.part.type === 'memory' ? [m.part.rule] : []))
    const [rule] = await ruleIn(a)
    const [change] = await a.waitingMemory()
    expect(rule).toEqual({ key: change.key, rev: change.rev, text: change.proposed, was: change.text })
    expect(await a.memoryProposal(rule.key, rule.rev)).toEqual({ state: 'waiting', now: change })
    // Known at once too, so the card's first draw is its final one.
    expect(a.memoryStandingNow(rule.key, rule.rev)).toEqual({ state: 'waiting', now: change })
    await a.reviewMemory(rule.key, rule.rev, true)
    expect(await new MockAgent().memoryProposal(rule.key, rule.rev)).toEqual({ state: 'approved' })
  })
  it('a Member reads that a proposal waits, never the words that wait; a moved one reads replaced', async () => {
    const a = load({ roles: { [ME_ID]: 'member' }, memoryWaiting: [{ ...line(1, 'Kestrel wants PDFs'), rev: 2 }] })
    expect(await a.memoryProposal(line(1, '').key, 2)).toEqual({ state: 'waiting' })
    expect(await a.memoryProposal(line(1, '').key, 1)).toEqual({ state: 'replaced' })
  })
})
