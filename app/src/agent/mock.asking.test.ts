// The mock's actions and permissions as the screens reach them (the demo catch-up's PR 1). Ways it can fail, written first:
//  1. Settings > Always allowed or Activity reads no permission in the demo, or one in a scenario that shows no actions;
//  2. Always allow on a demo card leaves the permission list as it was, or Remove through the client leaves it;
//  3. a Pause after an approval sends a card that went out back, or lets a waiting card take an approval;
//  4. the bell's approval notices show where the demo shows no actions;
//  5. the demo's data has a stage: a turn shows only in one.
// The Slack posts on Today (payout, stuck order) follow the product's post card (the review's High 2), written first:
//  6. a post is still offered once #ops-alerts is unlisted, or an unlisting after it went out changes it;
//  7. a post is approved while the agent is paused, or a Pause after it went out changes it;
//  8. a post can be edited; 9. a post sent back says nothing of why, or never reaches the bell.
import { describe, expect, it, vi } from 'vitest'
import { hasDraft } from '../state/derive'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const { MockAgent } = await import('./mock')
await (await import('./testing/warm-engine')).warmMockEngine()
const fresh = () => { store.clear(); return new MockAgent() }
const WHOLESALE = 'ac_demoWholesaleTag000000'
const errorOf = (p: Promise<unknown>) => p.then(() => 'resolved', (e: unknown) => e)
// The server's words (sample-data/actions.json; server/outbox/demo-parity.test.ts holds them equal).
const LAPSE = { paused: 'Your Inhouse agent was paused, so this needs your approval again.', channel: 'The channel isn’t listed any more, so this needs your approval again.' }
const POSTS = ['payout', 'stuck']
const post = (a: InstanceType<typeof MockAgent>, id: string) => a.read().problems.find(p => p.id === id)!
/** Slack notices with #ops-alerts taken off the list. */
const unlist = async (a: InstanceType<typeof MockAgent>) => { const l = await a.listNotifyChannels(); await a.saveNotifyChannels({ ifRev: l.rev, channelIds: [] }) }

describe('the mock: asking first and Always allow', () => {
  it('lists the seeded permissions in the Normal scenario only', async () => {
    const a = fresh()
    expect((await a.permissions()).map(p => p.title)).toEqual(['Post messages to Slack', 'Post messages to Slack', 'Add stock'])
    a.setDemo({ scenario: 'Cap reached' })
    expect(await a.permissions()).toEqual([])
    expect(await a.actions()).toEqual([])
  })

  it('Always allow adds a permission; Remove through the client takes it away', async () => {
    const a = fresh()
    const card = await a.action(WHOLESALE)
    await a.answerAction(WHOLESALE, card.rev, 'always')
    const made = (await a.permissions()).find(p => p.title === 'Add tags to orders')!
    expect(made).toBeDefined()
    expect((await a.removePermission(made.id, made.rev)).some(p => p.id === made.id)).toBe(false)
    expect(await errorOf(a.removePermission(made.id, made.rev))).toMatchObject({ code: 'not_found' })
  })

  it('a Pause after an approval leaves it gone out (no hold): nothing is sent back, and a waiting card takes no approval until Resume', async () => {
    vi.useFakeTimers()
    try {
      const a = fresh()
      const heard: { actionId: string; rev: number }[] = []
      const off = a.onActionUpdated(u => heard.push(u))
      const card = await a.action(WHOLESALE)
      await a.answerAction(WHOLESALE, card.rev, 'once')
      await a.pause()
      await vi.advanceTimersByTimeAsync(0)
      const sent = await a.action(WHOLESALE)
      expect(sent).toMatchObject({ state: 'sent' })
      // Only its going out is heard (as action.updated): the pause sends nothing back.
      expect(heard).toEqual([{ actionId: WHOLESALE, rev: sent.rev }])
      expect(a.listNotifications().some(n => n.text === 'Approval sent back')).toBe(false)
      const other = 'ac_demoOpsAlertsPost00000'
      const waiting = await a.action(other)
      expect(await errorOf(a.answerAction(other, waiting.rev, 'once'))).toMatchObject({ code: 'conflict', reason: 'paused' })
      await a.resume()
      expect((await a.answerAction(other, waiting.rev, 'once')).state).toBe('approved')
      off()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a Pause and then Reset demo in the same moment leave the fresh demo as it starts: no card sent back, no notice', async () => {
    vi.useFakeTimers()
    try {
      const a = fresh()
      const card = await a.action(WHOLESALE)
      await a.answerAction(WHOLESALE, card.rev, 'once')
      void a.pause()
      a.reset()
      await vi.advanceTimersByTimeAsync(0)
      expect(a.listNotifications().some(n => n.text === 'Approval sent back')).toBe(false)
      expect(await a.action(WHOLESALE)).toMatchObject({ state: 'waiting', rev: 1 })
      expect((await a.action(WHOLESALE)).lapsed).toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it("the bell's approval notices show only where the demo shows its actions", () => {
    const a = fresh()
    const approvals = () => a.listNotifications().filter(n => n.link.to === 'page' && n.link.page === 'approvals' && n.who === 'Inhouse').map(n => n.text)
    expect(approvals()).toEqual(['Approval waiting', 'A send needs a check', 'A question is waiting', 'An approval expired'])
    a.setDemo({ scenario: 'Tool disconnected' })
    expect(approvals()).toEqual([])
  })

  it('has no stage: no chat turn names one', () => {
    const a = fresh()
    for (const c of a.read().chat.chats) for (const t of c.turns) expect('stage' in t, c.id).toBe(false)
  })

  describe("the Slack posts on Today follow the product's post card", () => {
    it('are not offered once #ops-alerts is unlisted: findings with no draft, and approving one is refused with the server\'s words; listed again, they are posts again', async () => {
      const a = fresh()
      expect(POSTS.map(id => post(a, id).draft.kind)).toEqual(['Slack post', 'Slack post'])
      await unlist(a)
      for (const id of POSTS) {
        expect(hasDraft(post(a, id)), id).toBe(false)
        expect(post(a, id).draft.kind, id).toBeUndefined()
        expect(await errorOf(a.approve(id))).toMatchObject({ code: 'conflict', message: LAPSE.channel })
      }
      expect(a.getSnapshot().approved).toEqual({})
      const l = await a.listNotifyChannels()
      await a.saveNotifyChannels({ ifRev: l.rev, channelIds: ['C0DEMO0001'] })
      for (const id of POSTS) expect(hasDraft(post(a, id)), id).toBe(true)
    })

    it('an approved post went out at once (no hold), so #ops-alerts unlisted after it leaves it sent, with no notice', async () => {
      vi.useFakeTimers()
      try {
        const a = fresh()
        await a.actions()
        await a.approve('payout')
        await vi.advanceTimersByTimeAsync(0)
        await unlist(a)
        await vi.advanceTimersByTimeAsync(0)
        expect(a.getSnapshot().sent.payout).toBe(true)
        expect(post(a, 'payout').lapsed).toBeUndefined()
        expect(a.listNotifications().some(n => n.text === 'Approval sent back')).toBe(false)
        // The post that was never approved says nothing of a lapse.
        expect(post(a, 'stuck').lapsed).toBeUndefined()
      } finally {
        vi.useRealTimers()
      }
    })

    it('are refused while the agent is paused, and Resume takes them again', async () => {
      const a = fresh()
      await a.pause()
      for (const id of POSTS) expect(await errorOf(a.approve(id))).toMatchObject({ code: 'conflict', reason: 'paused' })
      expect(a.getSnapshot().approved).toEqual({})
      await a.resume()
      expect(await errorOf(a.approve('payout'))).toBe('resolved')
    })

    it('an approved post went out at once (no hold), so a Pause after it leaves it sent, still a post, with no notice', async () => {
      vi.useFakeTimers()
      try {
        const a = fresh()
        await a.actions()
        await a.approve('stuck')
        await vi.advanceTimersByTimeAsync(0)
        await a.pause()
        await vi.advanceTimersByTimeAsync(0)
        expect(a.getSnapshot().sent.stuck).toBe(true)
        expect(post(a, 'stuck').lapsed).toBeUndefined()
        expect(post(a, 'stuck').draft.kind).toBe('Slack post')
        expect(a.listNotifications().some(n => n.text === 'Approval sent back')).toBe(false)
      } finally {
        vi.useRealTimers()
      }
    })

    it('cannot be edited: the product\'s card has no edit', async () => {
      const a = fresh()
      for (const id of POSTS) expect(await errorOf(a.editDraft(id, 'my own words'))).toMatchObject({ code: 'invalid' })
      expect(a.getSnapshot().edits).toEqual({})
      // A real draft still takes a note.
      expect(await errorOf(a.editDraft('returns', 'a note'))).toBe('resolved')
    })
  })
  describe('the chat a card came from is dated after its asks (issue 751)', () => {
    // This PR's chat only: the VIP and Ridge chats are older than their cards on main too (a separate follow-up).
    it('every ask card in the wholesale and gift tags chat was asked before that chat was last active', async () => {
      const a = fresh()
      const chats = new Map(a.read().chat.chats.map(c => [c.id, c.at.ms]))
      const cards = (await a.actions()).filter(c => c.chatId === 'order-tags')
      expect(cards.length).toBe(3)
      for (const c of cards) expect(c.askedAt.ms, `${c.title} in ${String(c.chatId)}`).toBeLessThanOrEqual(chats.get(c.chatId!)!)
    })
  })

  describe("what a finding opens", () => {
    it('its routine run, the morning check, not a drafted fix; a draft opens how it was made, and a post sent back to a finding opens the run that found it', async () => {
      const a = fresh()
      const steps = async (id: string) => (await a.getTrace(`draft:${id}`))!
      for (const id of ['stock', 'oversell', 'po']) {
        const t = await steps(id)
        expect(t.title, id).toBe('Morning check')
        expect(JSON.stringify(t.steps), id).not.toMatch(/Drafted it in your words|Sent to Approvals/)
      }
      expect((await steps('returns')).title).toBe('Drafted a fix for 11 returns are not restocked')
      expect((await steps('payout')).title).toBe('Drafted a fix for Amazon paid out $1,240 less than expected')
      expect((await steps('stuck')).title).toMatch(/^Drafted a fix for /)
      await unlist(a)
      expect((await steps('stuck')).title).toBe('Morning check')
      // The payout check found this one, and its own steps aren't recorded: never the morning check's.
      expect((await steps('payout')).title).toBe('Drafted a fix for Amazon paid out $1,240 less than expected')
      expect(a.read().problems.find(p => p.id === 'payout')).not.toHaveProperty('runChatId')
    })
  })
})
