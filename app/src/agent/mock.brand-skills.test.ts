// The mock's brand skills. Ways it can fail, written down first:
//  1. a sample brand skill can't be deleted, one of Inhouse's built-in ones can, or a deleted one comes back on reload;
//  2. a skill made in a chat this session can't be deleted;
//  3. a skill changed in a chat (saved `server.skillsChanged`) doesn't show it, or one of ours is marked changed;
//  4. a brand skill doesn't say the demo's admin may change it, or one of ours does.
import { describe, expect, it, vi } from 'vitest'

const store = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
})
const { MockAgent } = await import('./mock')
await (await import('./testing/warm-engine')).warmMockEngine()
const { meta } = await import('./data')
const { BRAND_PRIVATE_SKILLS_MAX, BRAND_TEAM_SKILLS_MAX, MAKER_PRIVATE_SKILLS_FULL_TEXT, PRIVATE_SKILLS_FULL_TEXT, TEAM_SKILLS_FULL_TEXT } = await import('../../shared/protocol/skill-caps')

const STATE_KEY = 'inhouse.demo.v2'
const BRAND = 'Stuck order nudge'
const fresh = (saved: Record<string, unknown> = {}) => {
  store.clear()
  store.set(STATE_KEY, JSON.stringify(saved))
  return new MockAgent()
}
const names = (a: InstanceType<typeof MockAgent>) => a.read().skills.map(s => s.n)
const errorOf = (p: Promise<unknown>) => p.then(() => 'resolved', (e: unknown) => e)

describe('the mock: brand skills', () => {
  it('the sample has brand skills its admin may change (one shared, one private to the admin, two private to other people); ours carry no canChange', () => {
    const a = fresh()
    const mine = a.read().skills.filter(s => s.mine)
    expect(mine.map(s => [s.n, s.canChange, s.visibility])).toEqual([[BRAND, true, 'team'], ['Wholesale order summary', true, 'private'], ['Return reason summary', true, 'private'], ['Creator code check', true, 'private']])
    for (const s of a.read().skills.filter(x => !x.mine)) expect(s.canChange).toBeUndefined()
    // Every sample maker is on the team, so none of the sample's skills says its maker has left.
    for (const s of mine) expect(s.makerLeft).toBe(false)
  })

  it("deletes a sample brand skill (and it stays gone after a reload); refuses one of Inhouse's built-in ones", async () => {
    const a = fresh()
    const ours = a.read().skills.find(s => !s.mine)!.n
    expect(await errorOf(a.deleteSkill(ours))).toMatchObject({ code: 'forbidden' })
    await a.deleteSkill(BRAND)
    expect(names(a)).not.toContain(BRAND)
    expect(names(a)).toContain(ours)
    expect(names(new MockAgent())).not.toContain(BRAND)
  })

  it('deletes a skill made in a chat this session', async () => {
    const made = { n: 'Weekly wholesale report', d: 'Writes it.', icon: 'menu_book', need: 0, by: 'Sam Mercer, in a task', used: 'New today', mine: true }
    const a = fresh({ skillsExtra: [made] })
    expect(a.getSnapshot().skillsExtra.map(s => s.n)).toEqual([made.n])
    await a.deleteSkill(made.n)
    expect(a.getSnapshot().skillsExtra).toEqual([])
  })

  it('shows when a brand skill was changed in a chat, and never marks one of ours', () => {
    const changed = { iso: '2026-11-20T10:00:00.000Z', ms: Date.parse('2026-11-20T10:00:00.000Z') }
    const ours = fresh().read().skills.find(s => !s.mine)!.n
    const a = fresh({ server: { skillsChanged: { [BRAND]: changed, [ours]: changed } } })
    expect(a.read().skills.find(s => s.n === BRAND)).toMatchObject({ updatedAt: changed, used: 'Changed today' })
    expect(a.read().skills.find(s => s.n === ours)!.used).not.toBe('Changed today')
  })

  it('shares a skill with the team and takes it back, and it stays after a reload', async () => {
    const a = fresh()
    const vis = (m: InstanceType<typeof MockAgent>, n: string) => m.read().skills.find(s => s.n === n)?.visibility
    await a.setSkillSharing('Return reason summary', 'team')
    expect(vis(a, 'Return reason summary')).toBe('team')
    expect(vis(new MockAgent(), 'Return reason summary')).toBe('team')
    await a.setSkillSharing(BRAND, 'private')
    expect(vis(a, BRAND)).toBe('private')
  })

  it('shares a skill made in a chat (private until then), and refuses one of Inhouse\'s built-in ones', async () => {
    const made = { n: 'Weekly wholesale report', d: 'Writes it.', icon: 'menu_book', need: 0, by: 'Sam Mercer, in a task', used: 'New today', mine: true, canChange: true, visibility: 'private' }
    const a = fresh({ skillsExtra: [made] })
    await a.setSkillSharing(made.n, 'team')
    expect(a.getSnapshot().skillsExtra[0]!.visibility).toBe('team')
    const ours = a.read().skills.find(s => !s.mine)!.n
    expect(await errorOf(a.setSkillSharing(ours, 'team'))).toMatchObject({ code: 'forbidden' })
    expect(await errorOf(a.setSkillSharing('No such skill', 'team'))).toMatchObject({ code: 'conflict' })
  })

  it("a Member sees the team's skills and their own, never another person's private one, and changes only their own", async () => {
    const a = fresh()
    a.setDemo({ scenario: 'Normal', viewAs: 'member' })
    expect(names(a)).toContain(BRAND)
    expect(names(a)).not.toContain('Return reason summary')
    expect(names(a)).not.toContain('Creator code check')
    // The member is Sam: the team's skill Sam made is theirs to change; one made by someone else is not.
    expect(a.read().skills.find(s => s.n === BRAND)!.canChange).toBe(true)
    await a.setSkillSharing(BRAND, 'private')
    expect(a.read().skills.find(s => s.n === BRAND)!.visibility).toBe('private')
  })

  // The demo refuses past the caps in the product's own words (shared/protocol/skill-caps.ts).
  /** The brand's own skills as the Skills page would list them: the chat-made ones and the sample's. */
  const all = (a: InstanceType<typeof MockAgent>) => [...a.getSnapshot().skillsExtra, ...a.read().skills]
  const extra = (n: string, visibility: 'team' | 'private', maker = 'Pat Example') => ({ n, d: 'Does it.', icon: 'menu_book', need: 0, by: `${maker}, in a task`, used: 'New today', mine: true, canChange: true, visibility })
  it('refuses a 26th team skill, in the words the product gives, and shares it once there is room', async () => {
    // The sample's one shared skill plus 24 more make the team's 25.
    const a = fresh({ skillsExtra: [extra('Waiting', 'private'), ...Array.from({ length: BRAND_TEAM_SKILLS_MAX - 1 }, (_, i) => extra(`Shared ${i}`, 'team'))] })
    expect(all(a).filter(s => s.mine && (s.visibility ?? 'team') === 'team')).toHaveLength(BRAND_TEAM_SKILLS_MAX)
    const refused = await errorOf(a.setSkillSharing('Waiting', 'team'))
    expect(refused).toMatchObject({ code: 'invalid', message: TEAM_SKILLS_FULL_TEXT })
    expect(all(a).find(s => s.n === 'Waiting')!.visibility).toBe('private')
    await a.setSkillSharing('Shared 0', 'private')
    await a.setSkillSharing('Waiting', 'team')
    expect(all(a).find(s => s.n === 'Waiting')!.visibility).toBe('team')
  })

  it("an admin taking back another person's skill hears about the maker's 10, not their own count", async () => {
    // Pat has 10 private skills; the demo's admin (Sam) has few. Sam taking Pat's shared skill back is refused in the maker's words.
    const a = fresh({ skillsExtra: [extra('Pat shared', 'team'), ...Array.from({ length: BRAND_PRIVATE_SKILLS_MAX }, (_, i) => extra(`Pat private ${i}`, 'private'))] })
    const mineCount = all(a).filter(s => s.mine && (s.visibility ?? 'team') === 'private' && s.by.startsWith(meta.currentUser.name)).length
    expect(mineCount).toBeLessThan(BRAND_PRIVATE_SKILLS_MAX)
    expect(await errorOf(a.setSkillSharing('Pat shared', 'private'))).toMatchObject({ code: 'invalid', message: MAKER_PRIVATE_SKILLS_FULL_TEXT })
  })

  it("refuses taking back one of the viewer's own skills as their 11th private skill, in the product's words", async () => {
    const me = meta.currentUser.name
    // The viewer already has some private sample skills: top up to 10 with their own made in chats.
    const owned = all(fresh()).filter(s => s.mine && (s.visibility ?? 'team') === 'private' && s.by.startsWith(me)).length
    const a = fresh({ skillsExtra: [extra('Shared back', 'team', me), ...Array.from({ length: BRAND_PRIVATE_SKILLS_MAX - owned }, (_, i) => extra(`Private ${i}`, 'private', me))] })
    expect(await errorOf(a.setSkillSharing('Shared back', 'private'))).toMatchObject({ code: 'invalid', message: PRIVATE_SKILLS_FULL_TEXT })
    // Deleting one of their private skills frees a slot.
    await a.deleteSkill('Private 0')
    await a.setSkillSharing('Shared back', 'private')
    expect(all(a).find(s => s.n === 'Shared back')!.visibility).toBe('private')
  })
})
