// Phase 9 P9: the demo's mock fixes. Ways it can fail, written down first:
//  1. issue 909: a saved demo whose toggles have no web search row reads it on (existing brands stay off), or a fresh one off;
//  2. issue 916: "How do I delete a file from the Library?" gets the price-list reply;
//  3. issue 917: a regenerate at the 10-skill cap is refused though it replaces a skill, or two chats both pass the cap;
//  4. issue 915: an Admin sees nothing when a card is handed to the admins, or the Member does, or it repeats;
//  5. issue 921: no answer in the demo shows the product's "[link removed]";
//  6. issue 912: no demo card offers "Always allow for this routine", or its grant covers more than the routine.
import { describe, expect, it, vi } from 'vitest'
import { fc, test } from '@fast-check/vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const { MockAgent } = await import('./mock')
const { buildScript, isLibraryAsk } = await import('./mock-script')
const { routineIdOf } = await import('./data')
const { BRAND_PRIVATE_SKILLS_MAX, PRIVATE_SKILLS_FULL_TEXT } = await import('../../shared/protocol/skill-caps')
import type { ScriptHost } from './mock-script'
import type { MessagePart } from './types'

const STATE_KEY = 'inhouse.demo.v2'
const fresh = (saved?: Record<string, unknown>) => {
  store.clear()
  if (saved) store.set(STATE_KEY, JSON.stringify(saved))
  return new MockAgent()
}

describe('issue 909: web search is on for a new demo, and off where a saved demo has no row', () => {
  it('a new demo has it on', () => expect(fresh().getSnapshot().toggles['t:websearch']).toBe(true))
  it('a saved demo with other toggles and no search row keeps it off, as an existing brand does', () => {
    expect(fresh({ toggles: { 't:webfetch_on': true } }).getSnapshot().toggles['t:websearch']).toBeUndefined()
  })
  it('a saved demo that turned it off keeps it off', () => {
    expect(fresh({ toggles: { 't:websearch': false } }).getSnapshot().toggles['t:websearch']).toBe(false)
  })
})

describe('issue 916: a how-to question about the Library is not a request to use a file', () => {
  it.each([
    'How do I delete a file from the Library?',
    'how can I rename a sheet in the library',
    'Where do I find the files I uploaded?',
    'Can I upload a file to the Library?',
    'What happens to a file I uploaded when I delete it?',
  ])('%j', q => expect(isLibraryAsk(q)).toBe(false))
  test.prop([fc.constantFrom('delete', 'rename', 'download', 'share', 'find'), fc.constantFrom('a file', 'a sheet', 'the price list'), fc.constantFrom('How do I', 'How can I', 'how to', 'Where do I')])(
    'no how-to wording reaches the scripted reply', (verb, noun, lead) => {
      expect(isLibraryAsk(`${lead} ${verb} ${noun} from the Library?`)).toBe(false)
    })
  it('the request still takes it', () => expect(isLibraryAsk('use the price list I uploaded')).toBe(true))
})

/** A script host over a real mock's state, with the skills it holds. */
const hostOf = (a: InstanceType<typeof MockAgent>, runInfo = new Map<string, { trace: string; skill?: string }>()) => {
  const priv = (a as unknown as { state: ScriptHost['state'] })
  return {
    demo: { scenario: 'Normal' }, get state() { return priv.state }, startedAt: 0, runInfo,
    k: { chats: [], tools: a.read().tools, traceKey: (t: string) => t, meName: () => 'Sam Mercer', changeSkill: () => {} },
    read: () => a.read(), commit: () => true,
  } as unknown as ScriptHost
}
const textOf = (parts: MessagePart[]) => parts.map(p => (p.type === 'text' ? p.text : '')).join('\n')
const extra = (n: string, maker = 'Sam Mercer') => ({ n, d: 'Does it.', icon: 'menu_book', need: 0, by: `${maker}, in a chat`, used: 'New today', mine: true, canChange: true, madeByMe: true, visibility: 'private' })

describe('issue 917: the private-skill cap, checked when the answer is shown and not counting the skill it replaces', () => {
  const ASK = 'Create a skill that summarizes wholesale orders every week'
  const atCap = () => {
    const a = fresh()
    const owned = a.read().skills.filter(s => s.mine && (s.visibility ?? 'team') === 'private' && s.by.startsWith('Sam Mercer')).length
    const n = BRAND_PRIVATE_SKILLS_MAX - owned
    return fresh({ skillsExtra: Array.from({ length: n }, (_, i) => extra(`Private ${i}`)) })
  }
  it('under the cap it makes the skill', () => {
    const a = fresh()
    const s = buildScript(hostOf(a), ASK, 'c1')
    expect(s.refuse?.(undefined)).toBeNull()
    expect(s.after).toBeTypeOf('function')
  })
  it('at the cap a new skill is refused in the product\'s words, and nothing is made', () => {
    const a = atCap()
    const s = buildScript(hostOf(a), ASK, 'c1')
    expect(s.refuse?.(undefined)).toEqual({ type: 'text', text: `Not saved. ${PRIVATE_SKILLS_FULL_TEXT}` })
  })
  it('at the cap, a regenerate of the run that made one of them replaces it, so it is not refused', () => {
    const a = atCap()
    const runInfo = new Map([['r_replaced', { trace: 'generic', skill: 'Private 0' }]])
    const s = buildScript(hostOf(a, runInfo), ASK, 'c1')
    expect(s.refuse?.('r_replaced')).toBeNull()
    expect(s.refuse?.('r_other')).not.toBeNull()
  })
  it('the cap is read when the answer is shown: a skill another chat saved after this one was planned counts', () => {
    const a = fresh()
    const host = hostOf(a)
    const s = buildScript(host, ASK, 'c1')
    expect(s.refuse?.(undefined)).toBeNull()
    const owned = a.read().skills.filter(x => x.mine && (x.visibility ?? 'team') === 'private' && x.by.startsWith('Sam Mercer')).length
    const priv = a as unknown as { state: { skillsExtra: unknown[] } }
    priv.state = { ...priv.state, skillsExtra: Array.from({ length: BRAND_PRIVATE_SKILLS_MAX - owned }, (_, i) => extra(`Late ${i}`)) } as never
    expect(s.refuse?.(undefined)).not.toBeNull()
  })
})

describe('issue 915: an approval handed to the admins reaches an Admin\'s bell, once', () => {
  const handed = (a: InstanceType<typeof MockAgent>) => a.listNotifications().filter(n => n.id.startsWith('n-handed-over-'))
  it('removing the mark while the Member\'s card waits puts "Approval waiting" in the Admin\'s bell, not the Member\'s', async () => {
    const a = fresh()
    a.setDemo({ scenario: 'Normal', viewAs: 'member' })
    await a.actions()
    a.setDemo({ scenario: 'Normal', viewAs: 'admin' })
    expect(handed(a)).toHaveLength(0)
    await a.setSetting('t:mcp_member_approve', null)
    const notes = handed(a)
    expect(notes).toHaveLength(1)
    expect(notes[0]).toMatchObject({ waiting: true, unread: true, link: { to: 'page', page: 'approvals' } })
    // Put back and removed again: the card is the admins' for good, so no second notice.
    await a.setSetting('t:mcp_member_approve', 'mcp:larkdesk')
    await a.setSetting('t:mcp_member_approve', null)
    expect(handed(a)).toHaveLength(1)
    a.setDemo({ scenario: 'Normal', viewAs: 'member' })
    expect(handed(a)).toHaveLength(0)
  })
})

describe('issue 921: the demo shows a removed link as the product leaves it', () => {
  it('a request for a link to an order gets the label with "[link removed]" and no address', () => {
    const s = buildScript(hostOf(fresh()), 'Give me the link to order 4512', 'c1')
    const text = textOf(s.parts)
    expect(text).toContain('[Order 4512 in Shopify] [link removed]')
    expect(text).not.toMatch(/https?:|\]\(/)
    expect(text).not.toContain('—')
  })
  it('a plain question about an order is not taken for it', () => {
    expect(textOf(buildScript(hostOf(fresh()), 'Which order is oldest?', 'c1').parts)).not.toContain('[link removed]')
  })
})

describe('issue 912: a Run now of "Monday reorder list" asks a card with "Always allow for this routine"', () => {
  const MONDAY = routineIdOf('Monday reorder list')
  const card = async (a: InstanceType<typeof MockAgent>) => (await a.actions()).find(c => c.alwaysForRoutine)
  it('is absent until the routine runs, then waits with the routine\'s own Always allow', async () => {
    const a = fresh()
    a.setDemo({ scenario: 'Normal' })
    expect(await card(a)).toBeUndefined()
    await a.runRoutine(routineIdOf('Morning check'))
    expect(await card(a)).toBeUndefined()
    await a.runRoutine(MONDAY)
    const c = (await card(a))!
    expect(c).toMatchObject({ state: 'waiting', alwaysForRoutine: true, can: { alwaysAllow: true, allowOnce: true }, nudgeAlways: false })
    expect(c.alwaysCovers).toMatch(/in this routine only/)
    // A second run while it waits asks no second card.
    await a.runRoutine(MONDAY)
    expect((await a.actions()).filter(x => x.alwaysForRoutine)).toHaveLength(1)
  })
  it('Always allow makes a permission tied to the routine, which Settings lists as the routine\'s', async () => {
    const a = fresh()
    a.setDemo({ scenario: 'Normal' })
    await a.runRoutine(MONDAY)
    const c = (await card(a))!
    const done = await a.answerAction(c.id, c.rev, 'always')
    expect(done.state).toBe('approved')
    const mine = (await a.permissions()).filter(p => p.routine?.name === 'Monday reorder list')
    expect(mine.length).toBeGreaterThanOrEqual(1)
    expect(mine.some(p => p.id === done.permissionId)).toBe(true)
  })
  it('on day one, with no actions shown, it asks none', async () => {
    const a = fresh()
    a.setDemo({ scenario: 'First day' })
    await a.runRoutine(MONDAY)
    expect(await card(a)).toBeUndefined()
  })
})
