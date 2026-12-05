// Brand skills (P6a, master plan standing decision 6; Stage 2 A1 sharing): the store, the `skill_save` tool, routes 79,
// 84, 85 and 87 (handlers called directly; the matrix's role rule is matrix.test.ts's), and the run's start. Ways it
// can fail, written first:
//  1. a member deletes another member's skill, or an admin can't; a removed admin still can; the agent changes a team
//     skill or another person's private one (an admin's included);
//  2. an 11th private skill for one person, a 26th team skill, or a run's skills (team plus the person's own) past 384 KiB
//     is saved or shared; a private skill counts against the team's cap, or one person's against another's;
//  3. a stale rev deletes, or a refused write changes anything or writes an audit line;
//  4. an audit line holds the skill's name, description or instructions;
//  5. frontmatter (`allowed-tools` and the like) survives into what's kept, served or sent to the runner;
//  6. a routine's run (`m_system`) saves a skill;
//  7. the list shows a brand skill without its maker, or says the reader may change one they may not;
//  8. an unknown name or id answers anything but 404; one of ours can be read but a brand skill can't, or the other way;
//  9. a turn's start doesn't carry the brand's skills as they are when it's placed;
// 10. a private skill reaches anyone but its maker: another member's list, page or run, the Inhouse team, a routine's
//     run (`m_system`), or the "name taken" refusal's words;
// 11. sharing is done by someone other than the maker or an admin, at a stale rev, without its audit line, or with a
//     line holding more than the id; a refused share changes anything;
// 12. a deleted member's private skills survive, or their team skills go.
import { env } from 'cloudflare:workers'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { deleteBrandSkill, listSkills, readSkill, setBrandSkillSharing } from '../api/skills.ts'
import { SKILL_PAGE_HEADER, SKILL_PAGE_SHAPE } from '../../shared/protocol/skill-page.ts'
import { openStores } from '../db/stores.ts'
import { ctx, lastLineId, personPrincipal, reqId } from '../db/test-support.ts'
import { TOOL_HANDLERS } from '../mcp/tools/index.ts'
import type { ToolResult, ToolScope } from '../mcp/server/tool.ts'
import { NAME_TAKEN_TEXT, NEEDS_PERSON_TEXT, SHARED_TEXT } from '../mcp/tools/skills/index.ts'
import { BRAND_SKILL_NO_OWNER_TEXT } from '../../shared/contract/skill.ts'
import { SKILL_BODY_TOO_LONG_TEXT } from '../../shared/protocol/skill-caps.ts'
import { BRAND_PRIVATE_SKILLS_MAX, BRAND_SKILL_BODY_MAX, BRAND_SKILLS_BYTES_MAX, BRAND_SKILLS_RUN_MAX, BRAND_TEAM_SKILLS_MAX, BrandSkillFile, BrandSkillFiles, brandSkillBodyProblem } from '../../shared/protocol/brand-skills.ts'
import { deleteSkill, saveSkill, setSkillVisibility, skillFiles } from './store.ts'
import type { BrandSkillRow } from './store.ts'

const db = env.DB
const stores = openStores(env)
const DANA = 'm_bs_dana'
const LEO = 'm_bs_leo'
const ADMIN = 'm_bs_admin'
const GONE_ADMIN = 'm_bs_gone'
const NOW = 1_800_000_000_000
const at = (actorId: string) => ({ actorId, requestId: reqId(), nowMs: NOW })
const inhouse = { kind: 'inhouse', memberId: 'm_bs_ih', subject: 's_i', grant: { id: 'g', endsAtMs: NOW + 1 }, requestId: 'r', expMs: 4_102_444_800_000 } as const
const SECRET = 'Zebra-Ledger-secret-words'
const skill = (name: string, over: { description?: string; body?: string } = {}) => ({ name, description: over.description ?? `Writes the ${name}.`, body: over.body ?? `Read the orders.\n\n${SECRET}` })

beforeAll(async () => {
  for (const [id, role, status] of [[DANA, 'member', 'active'], [LEO, 'member', 'active'], [ADMIN, 'admin', 'active'], [GONE_ADMIN, 'admin', 'removed']] as const) {
    await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', ?, ?, ?, 0) ON CONFLICT (id) DO NOTHING").bind(id, role, status, id === DANA ? 'Dana Example' : 'Test person').run()
  }
  await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES ('m_bs_ih', 'inhouse', NULL, 'active', 'Inhouse', 0) ON CONFLICT (id) DO NOTHING").run()
})
let from = 0
beforeEach(async () => {
  await db.prepare('DELETE FROM brand_skills').run()
  from = await lastLineId(db)
})
const auditLines = async () => (await db.prepare("SELECT actor_id, action, target_kind, target_id, args_json FROM audit_log WHERE action LIKE 'brand_skill.%' AND id > ? ORDER BY id").bind(from).all<Record<string, string>>()).results
const made = async (by: string, s = skill('weekly-report')) => {
  const o = await saveSkill(db, s, at(by))
  if (!('ok' in o)) throw new Error(`refused: ${JSON.stringify(o)}`)
  return o.ok
}
const route = async (h: typeof listSkills, principal: Parameters<typeof ctx>[1], init: Parameters<typeof ctx>[2]) => {
  const { c } = ctx(stores, principal, init)
  const res = await h(c as never)
  return { status: res.status, body: (await res.json()) as any }
}
const readRow = (name: string) => db.prepare('SELECT created_by, updated_by, rev FROM brand_skills WHERE name = ?').bind(name).first<{ created_by: string | null; updated_by: string | null; rev: number }>()
/** Shares a skill with the team as its maker would (route 87's store call), at its rev; the row as it is then. */
const shared = async (s: BrandSkillRow, by = s.created_by!) => {
  const o = await setSkillVisibility(db, { id: s.id, visibility: 'team', ifRev: s.rev }, at(by))
  if (!('ok' in o)) throw new Error(`not shared: ${JSON.stringify(o)}`)
  return o.ok
}
const ALL = { all: true } as const
const names = (b: { n: string }[]) => b.map(s => s.n)
const listSkills_ = (reader: { all: true }) => stores.brandSkills.list(reader)

describe('saving (the store)', () => {
  it('a member makes one, private at once; the frontmatter is dropped; the audit line holds the id only', async () => {
    const o = await saveSkill(db, skill('weekly-report', { body: '---\nname: x\nallowed-tools: Bash, WebFetch\n---\n\nRead the orders.\r\n' }), at(DANA))
    expect(o).toMatchObject({ created: true, ok: { name: 'weekly-report', body: 'Read the orders.', created_by: DANA, updated_by: DANA, rev: 1, visibility: 'private' } })
    const lines = await auditLines()
    expect(lines.map(l => [l.actor_id, l.action, l.target_kind])).toEqual([[DANA, 'brand_skill.created', 'brand_skill']])
    expect(JSON.parse(lines[0]!.args_json!)).toEqual({ skillId: (o as { ok: { id: string } }).ok.id })
  })

  it('only its maker changes their own private skill; another member, an admin and a removed admin hear only that the name is taken', async () => {
    const s = await made(DANA)
    expect(await saveSkill(db, skill('weekly-report', { body: 'Leo was here.' }), at(LEO))).toEqual({ refused: 'name_taken' })
    expect(await saveSkill(db, skill('weekly-report', { body: 'The admin was here.' }), at(ADMIN))).toEqual({ refused: 'name_taken' })
    expect(await saveSkill(db, skill('weekly-report', { body: 'Gone admin.' }), at(GONE_ADMIN))).toEqual({ refused: 'name_taken' })
    const byDana = await saveSkill(db, skill('weekly-report', { body: 'Dana changed it.' }), at(DANA))
    expect(byDana).toMatchObject({ created: false, ok: { body: 'Dana changed it.', rev: 2, created_by: DANA, visibility: 'private' } })
    expect((await auditLines()).map(l => [l.actor_id, l.action, l.target_id])).toEqual([
      [DANA, 'brand_skill.created', s.id], [DANA, 'brand_skill.changed', s.id],
    ])
  })

  it('nobody changes a team skill through the agent, its maker and an admin included, and the refusal changes nothing', async () => {
    const s = await shared(await made(DANA))
    const before = await auditLines()
    for (const who of [DANA, LEO, ADMIN]) expect(await saveSkill(db, skill('weekly-report', { body: `${who} was here.` }), at(who)), who).toEqual({ refused: 'shared' })
    expect(await readRow('weekly-report')).toEqual({ created_by: DANA, updated_by: DANA, rev: s.rev })
    expect(await auditLines()).toEqual(before)
  })

  it('a share that lands between the read and the write is refused by the statement itself', async () => {
    const s = await made(DANA)
    const racingDb = {
      prepare: (sql: string) => db.prepare(sql),
      async batch(statements: D1PreparedStatement[]) {
        await shared(s)
        return db.batch(statements)
      },
    }
    expect(await saveSkill(racingDb, skill('weekly-report', { body: 'Raced.' }), at(DANA))).toEqual({ refused: 'conflict' })
    expect(await saveSkill(db, skill('weekly-report', { body: 'Again.' }), at(DANA))).toEqual({ refused: 'shared' })
    expect((await stores.brandSkills.get('weekly-report', ALL))!.body).toBe(`Read the orders.\n\n${SECRET}`)
  })

  it('refuses a bad name, description or body with words the agent can pass on, and writes nothing', async () => {
    for (const bad of [skill('Weekly Report'), skill('pdf'), skill('claude-helper'), skill('x', { description: 'Uses <b>tags</b>' }), skill('x', { body: '---\na: 1\n---\n' }), skill('x', { body: 'a\u0007b' })]) {
      const o = await saveSkill(db, bad, at(DANA))
      expect(o, bad.name).toMatchObject({ refused: 'invalid' })
      expect((o as { why: string }).why.length).toBeGreaterThan(10)
    }
    expect((await db.prepare('SELECT count(*) AS n FROM brand_skills').first<{ n: number }>())!.n).toBe(0)
    expect(await auditLines()).toEqual([])
  })

  it.each(['insert', 'update'] as const)('refuses a save when membership ends immediately before the %s', async (operation) => {
    const actorId = `m_bs_race_${operation}`
    await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'member', 'active', 'Racing member', 0)").bind(actorId).run()
    if (operation === 'update') await made(actorId)
    const auditBefore = await auditLines()
    const racingDb = {
      prepare: (sql: string) => db.prepare(sql),
      async batch(statements: D1PreparedStatement[]) {
        if (operation === 'insert') {
          expect(await stores.members.pseudonymise(actorId, at(ADMIN))).toMatchObject({ ok: { id: actorId } })
        } else {
          // A removed member can still be named as creator, so ownership alone would allow this write.
          await db.prepare("UPDATE members SET status = 'removed' WHERE id = ?").bind(actorId).run()
        }
        return db.batch(statements)
      },
    }
    expect(await saveSkill(racingDb, skill('weekly-report', { body: 'Raced.' }), at(actorId))).toEqual({ refused: 'inactive' })
    expect(await readRow('weekly-report')).toEqual(operation === 'update' ? { created_by: actorId, updated_by: actorId, rev: 1 } : null)
    expect(await auditLines()).toEqual(auditBefore)
    if (operation === 'update') {
      const row = await stores.brandSkills.get('weekly-report', ALL)
      expect(await deleteSkill(db, { id: row!.id, ifRev: 1 }, at(actorId))).toEqual({ refused: 'not_owner' })
      expect(await readRow('weekly-report')).toMatchObject({ rev: 1 })
      expect(await auditLines()).toEqual(auditBefore)
    }
  })
})

describe('skill caps (S-34)', () => {
  const MARY = 'm_bs_mary'
  const big = '€'.repeat(BRAND_SKILL_BODY_MAX)
  const bigSkill = (name: string) => skill(name, { body: big })
  beforeAll(async () => {
    await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'member', 'active', 'Mary Example', 0) ON CONFLICT (id) DO NOTHING").bind(MARY).run()
  })
  const tiny = (name: string) => skill(name, { body: 'Short.' })
  /** `n` private skills for `by`, named `<prefix>-0` and on. */
  const makeMany = async (by: string, prefix: string, n: number) => {
    const rows: BrandSkillRow[] = []
    for (let i = 0; i < n; i++) rows.push(await made(by, tiny(`${prefix}-${i}`)))
    return rows
  }
  const shareErr = async (s: BrandSkillRow, visibility: 'team' | 'private', by = s.created_by!) => setSkillVisibility(db, { id: s.id, visibility, ifRev: s.rev }, at(by))

  it('the caps are the plan\'s: 25 team, 10 private each, 24,000-character bodies, 384 KiB a run', () => {
    expect([BRAND_TEAM_SKILLS_MAX, BRAND_PRIVATE_SKILLS_MAX, BRAND_SKILL_BODY_MAX, BRAND_SKILLS_BYTES_MAX]).toEqual([25, 10, 24_000, 393_216])
  })

  it('a person keeps 10 private skills: the 11th is refused, and another person still has all 10 of theirs', async () => {
    await makeMany(DANA, 'dana', BRAND_PRIVATE_SKILLS_MAX)
    expect(await saveSkill(db, tiny('dana-extra'), at(DANA))).toEqual({ refused: 'limit' })
    expect(await readRow('dana-extra')).toBeNull()
    // Changing one of the ten is still fine.
    expect(await saveSkill(db, skill('dana-0', { body: 'Changed.' }), at(DANA))).toMatchObject({ created: false })
    await makeMany(LEO, 'leo', BRAND_PRIVATE_SKILLS_MAX)
    expect(await saveSkill(db, tiny('leo-extra'), at(LEO))).toEqual({ refused: 'limit' })
  })

  it('private skills never count against the team: 25 shared skills fit beside everyone\'s private ones', async () => {
    const dana = await makeMany(DANA, 'dana', BRAND_PRIVATE_SKILLS_MAX)
    const leo = await makeMany(LEO, 'leo', BRAND_PRIVATE_SKILLS_MAX)
    // 20 of them go to the team, then the other person's private ones are all still there, and 5 more are shared.
    for (const s of [...dana, ...leo]) await shared(s)
    expect((await listSkills_(ALL)).filter(s => s.visibility === 'team')).toHaveLength(20)
    const admin = await makeMany(ADMIN, 'admin', 5)
    for (const s of admin) await shared(s)
    expect((await listSkills_(ALL)).filter(s => s.visibility === 'team')).toHaveLength(BRAND_TEAM_SKILLS_MAX)
    // The 26th is refused, whoever made it; it stays private.
    const late = await made(MARY, tiny('mary-late'))
    expect(await shareErr(late, 'team')).toEqual({ refused: 'team_limit' })
    expect(await shareErr(late, 'team', ADMIN)).toEqual({ refused: 'team_limit' })
    expect(await readRow('mary-late')).toMatchObject({ rev: 1 })
    // Mary can still save private skills: the team being full is not hers.
    await made(MARY, tiny('mary-two'))
  })

  it('sharing moves a skill from the person\'s private count to the team\'s, and taking it back moves it again', async () => {
    const rows = await makeMany(DANA, 'dana', BRAND_PRIVATE_SKILLS_MAX)
    expect(await saveSkill(db, tiny('eleventh'), at(DANA))).toEqual({ refused: 'limit' })
    const team = await shared(rows[0]!)
    // One private slot is free now.
    await made(DANA, tiny('eleventh'))
    expect(await saveSkill(db, tiny('twelfth'), at(DANA))).toEqual({ refused: 'limit' })
    // Taking it back would be her 11th private skill: refused, and still team.
    expect(await shareErr(team, 'private')).toEqual({ refused: 'private_limit' })
    expect(await readRow('dana-0')).toMatchObject({ rev: team.rev })
    // Free a slot by deleting one, and it goes back.
    expect(await deleteSkill(db, { id: rows[1]!.id, ifRev: 1 }, at(DANA))).toMatchObject({ ok: { name: 'dana-1' } })
    expect(await shareErr(team, 'private')).toMatchObject({ ok: { name: 'dana-0', visibility: 'private' } })
  })

  it('a deleted skill frees its slot, a private one and a team one', async () => {
    const rows = await makeMany(DANA, 'dana', BRAND_PRIVATE_SKILLS_MAX)
    expect(await deleteSkill(db, { id: rows[3]!.id, ifRev: 1 }, at(DANA))).toMatchObject({ ok: { name: 'dana-3' } })
    await made(DANA, tiny('dana-new'))
    // A full team: delete one shared skill and the next share fits.
    const team: BrandSkillRow[] = []
    for (const by of [LEO, ADMIN, MARY, LEO, ADMIN]) {
      for (const s of await makeMany(by, `t-${team.length}`, 5)) team.push(await shared(s))
      if (team.length >= BRAND_TEAM_SKILLS_MAX) break
    }
    expect(team).toHaveLength(BRAND_TEAM_SKILLS_MAX)
    const waiting = rows[0]!
    expect(await shareErr(waiting, 'team')).toEqual({ refused: 'team_limit' })
    expect(await deleteSkill(db, { id: team[0]!.id, ifRev: team[0]!.rev }, at(ADMIN))).toMatchObject({ ok: { id: team[0]!.id } })
    expect(await shareErr(waiting, 'team')).toMatchObject({ ok: { visibility: 'team' } })
  })

  it('holds a run\'s skills (team plus the person\'s own) to 384 KiB when saving, in the statement itself', async () => {
    // 24,000 three-byte characters is 72,000 bytes and a little: five fit in 384 KiB, the sixth doesn't.
    for (let i = 0; i < 5; i++) await made(DANA, bigSkill(`big-${i}`))
    expect(await saveSkill(db, bigSkill('big-5'), at(DANA))).toEqual({ refused: 'too_large' })
    // Growing one past the budget is refused too, and changes nothing.
    await db.prepare('DELETE FROM brand_skills').run()
    await made(DANA, tiny('small'))
    for (let i = 0; i < 5; i++) await made(DANA, bigSkill(`big-${i}`))
    expect(await saveSkill(db, skill('small', { body: big }), at(DANA))).toEqual({ refused: 'too_large' })
    expect((await skillFiles(db, DANA)).find(f => f.name === 'small')!.body).toBe('Short.')
    const files = await skillFiles(db, DANA)
    expect(BrandSkillFiles.safeParse(files).success).toBe(true)
    // Another person is not held to Dana's private skills.
    for (let i = 0; i < 5; i++) await made(LEO, bigSkill(`leo-big-${i}`))
  })

  it('the team\'s skills are in every person\'s 384 KiB: a run is held to team plus its own private ones', async () => {
    for (let i = 0; i < 3; i++) await shared(await made(DANA, bigSkill(`team-${i}`)))
    // Leo can keep 2 big private skills beside the 3 shared ones (5), not a third.
    await made(LEO, bigSkill('leo-0'))
    await made(LEO, bigSkill('leo-1'))
    expect(await saveSkill(db, bigSkill('leo-2'), at(LEO))).toEqual({ refused: 'too_large' })
    expect(BrandSkillFiles.safeParse(await skillFiles(db, LEO)).success).toBe(true)
  })

  it('sharing is refused when it would push some person\'s run past 384 KiB, and fits again once they make room', async () => {
    for (let i = 0; i < 3; i++) await shared(await made(DANA, bigSkill(`team-${i}`)))
    // Mary's run is 3 shared + 2 private = 5 big. Leo shares one of his: 4 shared + Mary's 2 = 6.
    const m1 = await made(MARY, bigSkill('mary-0'))
    await made(MARY, bigSkill('mary-1'))
    const l1 = await made(LEO, bigSkill('leo-0'))
    expect(await shareErr(l1, 'team')).toEqual({ refused: 'too_large' })
    expect(await readRow('leo-0')).toMatchObject({ rev: 1 })
    // Mary shares her own first: 4 shared + her remaining one = 5.
    await shared(m1)
    // Then Leo's: 5 shared + Mary's 1 = 6 would be too many.
    expect(await shareErr(l1, 'team')).toEqual({ refused: 'too_large' })
    expect(await deleteSkill(db, { id: (await stores.brandSkills.get('mary-1', ALL))!.id, ifRev: 1 }, at(MARY))).toMatchObject({ ok: { name: 'mary-1' } })
    expect(await shareErr(l1, 'team')).toMatchObject({ ok: { visibility: 'team' } })
    for (const who of [DANA, LEO, MARY]) expect(BrandSkillFiles.safeParse(await skillFiles(db, who)).success, who).toBe(true)
  })

  it('an upgrade: a person with 11 private skills from before the caps is never cut short, because the team stops growing at 24', async () => {
    // Made before the caps (25 in all, no per-person limit): 11 private skills of Dana's, written straight into the table.
    for (let i = 0; i < 11; i++) {
      await db.prepare("INSERT INTO brand_skills (id, name, description, body, created_by, created_at_ms, updated_by, updated_at_ms, rev, visibility) VALUES (?, ?, 'Old.', 'Old steps.', ?, 1, ?, 1, 1, 'private')")
        .bind(`bs_${'L'.repeat(21)}${'abcdefghijk'[i]}`, `legacy-${i}`, DANA, DANA).run()
    }
    // 24 more are shared by other people (10 + 10 + 4); the 24th brings Dana's run to 24 + 11 = 35.
    const others = [...await makeMany(LEO, 'leo', 10), ...await makeMany(ADMIN, 'adm', 10), ...await makeMany(MARY, 'mar', 4)]
    for (const o of others) await shared(o)
    const files = await skillFiles(db, DANA)
    expect(files).toHaveLength(BRAND_SKILLS_RUN_MAX)
    // One more would be a 36th in Dana's run, which `LIMIT 35` would drop without a word: refused, and nothing changes.
    const next = await made(MARY, tiny('mar-extra'))
    const before = await auditLines()
    expect(await shareErr(next, 'team')).toEqual({ refused: 'run_limit' })
    expect(await readRow('mar-extra')).toMatchObject({ rev: 1 })
    expect(await auditLines()).toEqual(before)
    expect(await skillFiles(db, DANA)).toHaveLength(BRAND_SKILLS_RUN_MAX)
    // Once Dana has fewer private skills there is room again.
    expect(await deleteSkill(db, { id: `bs_${'L'.repeat(21)}a`, ifRev: 1 }, at(DANA))).toMatchObject({ ok: { name: 'legacy-0' } })
    expect(await shareErr(next, 'team')).toMatchObject({ ok: { visibility: 'team' } })
    expect(await skillFiles(db, DANA)).toHaveLength(BRAND_SKILLS_RUN_MAX)
  })

  it('a body is counted in characters people see (code points), as the table counts it: 24,000 emoji fit, 24,001 do not', async () => {
    const fits = '😀'.repeat(BRAND_SKILL_BODY_MAX)
    const over = '😀'.repeat(BRAND_SKILL_BODY_MAX + 1)
    expect(brandSkillBodyProblem(fits)).toBeNull()
    expect(brandSkillBodyProblem(over)).toBe(SKILL_BODY_TOO_LONG_TEXT)
    expect(BrandSkillFile.safeParse({ name: 'emoji', description: 'Many.', body: fits }).success).toBe(true)
    expect(BrandSkillFile.safeParse({ name: 'emoji', description: 'Many.', body: over }).success).toBe(false)
    expect(await saveSkill(db, { name: 'emoji-over', description: 'Many.', body: over }, at(DANA))).toEqual({ refused: 'invalid', why: SKILL_BODY_TOO_LONG_TEXT })
    expect(await saveSkill(db, { name: 'emoji-fits', description: 'Many.', body: fits }, at(DANA))).toMatchObject({ created: true })
    expect(BrandSkillFiles.safeParse(await skillFiles(db, DANA)).success).toBe(true)
  })

  it('every refusal changes nothing and writes no audit line', async () => {
    await makeMany(DANA, 'dana', BRAND_PRIVATE_SKILLS_MAX)
    const before = await auditLines()
    expect(await saveSkill(db, tiny('dana-extra'), at(DANA))).toEqual({ refused: 'limit' })
    expect(await auditLines()).toEqual(before)
  })
})

describe('deleting (the store)', () => {
  it('its maker or an admin deletes it at its rev; a stale rev is a conflict; another member is refused (not found for a private one); an unknown id is not found', async () => {
    const a = await made(DANA, skill('a-skill'))
    const b = await shared(await made(DANA, skill('b-skill')))
    expect(await deleteSkill(db, { id: a.id, ifRev: 1 }, at(LEO))).toEqual({ refused: 'not_found' })
    expect(await deleteSkill(db, { id: b.id, ifRev: b.rev }, at(LEO))).toEqual({ refused: 'not_owner' })
    expect(await deleteSkill(db, { id: a.id, ifRev: 2 }, at(DANA))).toMatchObject({ conflict: { id: a.id, rev: 1 } })
    expect(await deleteSkill(db, { id: 'bs_AAAAAAAAAAAAAAAAAAAAAA', ifRev: 1 }, at(DANA))).toEqual({ refused: 'not_found' })
    expect(await auditLines()).toHaveLength(3)
    expect(await deleteSkill(db, { id: a.id, ifRev: 1 }, at(DANA))).toMatchObject({ ok: { id: a.id } })
    expect(await deleteSkill(db, { id: b.id, ifRev: b.rev }, at(ADMIN))).toMatchObject({ ok: { id: b.id } })
    expect(await skillFiles(db, DANA)).toEqual([])
    const lines = await auditLines()
    expect(lines.slice(3).map(l => [l.actor_id, l.action, l.target_id])).toEqual([[DANA, 'brand_skill.deleted', a.id], [ADMIN, 'brand_skill.deleted', b.id]])
    for (const l of lines) for (const word of [SECRET, 'a-skill', 'b-skill', 'Writes the']) expect(l.args_json).not.toContain(word)
    // Its name is free again.
    await made(LEO, skill('a-skill'))
  })
})

describe('skill_save (the tool)', () => {
  let n = 0
  const scope = (memberId: string): ToolScope => ({ memberId, chatId: 'c_bs', runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', nowMs: NOW, requestId: `req-bs-tool-${++n}` })
  const call = async (args: Record<string, unknown>, s: ToolScope): Promise<ToolResult> => {
    const h = TOOL_HANDLERS.get('skill_save')!
    return h.call(h.input.parse(args), s, { db })
  }
  it('saves as the run\'s person and says it is theirs alone until they share it on the Skills page; another member hears only that the name is taken', async () => {
    const a = await call(skill('weekly-report'), scope(DANA))
    expect(a.isError).toBeUndefined()
    expect(a.structuredContent).toMatchObject({ name: 'weekly-report', created: true })
    for (const words of ['"Only you"', 'next chat', '"Whole team" on the Skills page']) expect(a.content[0]!.text).toContain(words)
    expect(a.content[0]!.text).not.toContain('Just me')
    expect(a.content[0]!.text).not.toContain('live for the whole team')
    const b = await call(skill('weekly-report', { body: 'Changed.' }), scope(LEO))
    expect(b).toMatchObject({ isError: true, structuredContent: { error: 'conflict' } })
    expect(b.content[0]!.text).toBe(NAME_TAKEN_TEXT)
    // Neutral: the words name no person and say nothing of the skill.
    for (const word of ['Dana', 'private', 'Just me', 'Only you', 'made']) expect(NAME_TAKEN_TEXT).not.toContain(word)
  })
  it('a team skill is refused in words the agent passes on, for its maker and an admin too', async () => {
    await shared(await made(DANA))
    for (const who of [DANA, ADMIN]) {
      const r = await call(skill('weekly-report', { body: 'Changed.' }), scope(who))
      expect(r, who).toMatchObject({ isError: true, structuredContent: { error: 'forbidden' } })
      expect(r.content[0]!.text).toBe(SHARED_TEXT)
    }
    for (const words of ['Not saved', '"Only you"', 'Skills page', 'new name']) expect(SHARED_TEXT).toContain(words)
  })
  it("a routine's run is refused: a skill needs a person", async () => {
    const r = await call(skill('weekly-report'), scope('m_system'))
    expect(r).toMatchObject({ isError: true, structuredContent: { error: 'forbidden' } })
    expect(r.content[0]!.text).toBe(NEEDS_PERSON_TEXT)
    expect(await skillFiles(db, 'm_system')).toEqual([])
    expect((await db.prepare('SELECT count(*) AS n FROM brand_skills').first<{ n: number }>())!.n).toBe(0)
  })
  it.each(['m_smoke', 'm_bs_removed_member'])('refuses a new skill from %s without a write or audit line', async (actorId) => {
    if (actorId === 'm_bs_removed_member') {
      await db.prepare("INSERT INTO members (id, kind, role, status, created_at_ms) VALUES (?, 'person', 'member', 'removed', 0)").bind(actorId).run()
    }
    expect(await call(skill('weekly-report'), scope(actorId))).toMatchObject({
      isError: true, structuredContent: { error: 'forbidden' }, content: [{ text: 'Only an active team member can save a skill.' }],
    })
    expect((await db.prepare('SELECT count(*) AS n FROM brand_skills').first<{ n: number }>())!.n).toBe(0)
    expect(await auditLines()).toEqual([])
  })
  it('a bad name is refused with what to change', async () => {
    const r = await call(skill('Weekly report'), scope(DANA))
    expect(r).toMatchObject({ isError: true, structuredContent: { error: 'invalid' } })
    expect(r.content[0]!.text).toContain('lower-case')
  })
})

describe('routes 79, 84 and 85', () => {
  it("lists ours, then the brand's the reader sees with its maker's name and sharing; canChange is the maker's and an admin's, never the Inhouse team's", async () => {
    const s = await made(DANA, skill('weekly-report'))
    const list = async (p: Parameters<typeof ctx>[1]) => (await route(listSkills, p, { path: '/api/skills' })).body as Record<string, unknown>[] & { n: string }[]
    const OURS = ['dataviz', 'pdf', 'word', 'spreadsheet', 'slides', 'skill-creator', 'about-inhouse']
    // Private: its maker and an admin see it (the admin with its owner and state); another member and the Inhouse team don't.
    const asLeo = await route(listSkills, personPrincipal(LEO, 'member'), { path: '/api/skills' })
    expect(asLeo.status).toBe(200)
    expect(names(asLeo.body)).toEqual(OURS)
    expect(names(await list(inhouse as never))).toEqual(OURS)
    // `madeByMe` is by member id, never by name: the maker's own reads true, an admin looking at it reads false.
    expect((await list(personPrincipal(DANA, 'member'))).at(-1)).toMatchObject({ n: 'weekly-report', by: 'Dana Example', visibility: 'private', canChange: true, rev: 1, madeByMe: true, makerLeft: false })
    expect((await list(personPrincipal(ADMIN, 'admin'))).at(-1)).toMatchObject({ n: 'weekly-report', by: 'Dana Example', visibility: 'private', canChange: true, rev: 1, madeByMe: false, makerLeft: false })
    // Shared: everyone sees it.
    await shared(s)
    const mine = (await list(personPrincipal(LEO, 'member'))).at(-1)!
    expect(mine).toMatchObject({ n: 'weekly-report', by: 'Dana Example', mine: true, need: 0, canChange: false, rev: 2, visibility: 'team' })
    expect(mine).not.toHaveProperty('body')
    expect((await list(personPrincipal(DANA, 'member'))).at(-1)!.canChange).toBe(true)
    expect((await list(personPrincipal(ADMIN, 'admin'))).at(-1)!.canChange).toBe(true)
    expect((await list(inhouse as never)).at(-1)).toMatchObject({ n: 'weekly-report', canChange: false })
    for (const x of (await list(personPrincipal(LEO, 'member'))).slice(0, OURS.length)) expect(x.mine).toBeUndefined()
  })

  it('a brand skill\'s page: the first shape (no header) has no `references`, which a tab opened before reference files came in needs; the current shape has an empty list', async () => {
    await made(DANA, skill('weekly-report'))
    const as = (headers: Record<string, string>) => route(readSkill, personPrincipal(DANA, 'member'), { path: '/api/skills/weekly-report', params: { name: 'weekly-report' }, headers })
    expect(await as({})).toMatchObject({ status: 200 })
    expect((await as({})).body).not.toHaveProperty('references')
    expect((await as({ [SKILL_PAGE_HEADER]: SKILL_PAGE_SHAPE })).body.references).toEqual([])
  })

  it("reads one of ours (frontmatter and the licence note dropped) and a brand skill the reader sees; an unknown, ill-formed or unseen name is 404", async () => {
    const s = await made(DANA, skill('weekly-report'))
    const pdf = await route(readSkill, personPrincipal(LEO, 'member'), { path: '/api/skills/pdf', params: { name: 'pdf' } })
    expect(pdf.status).toBe(200)
    expect(pdf.body.body).toMatch(/^# PDF files/)
    expect(pdf.body.tools).toEqual([])
    const creator = await route(readSkill, personPrincipal(LEO, 'member'), { path: '/api/skills/skill-creator', params: { name: 'skill-creator' } })
    expect(creator.body.body).toMatch(/^# Skill Creator/)
    const dataviz = await route(readSkill, personPrincipal(LEO, 'member'), { path: '/api/skills/dataviz', params: { name: 'dataviz' }, headers: { [SKILL_PAGE_HEADER]: SKILL_PAGE_SHAPE } })
    // The engine's own skill has no file of ours: no instructions on its page (U-08), never a summary we wrote.
    expect(dataviz.body.body).toBeNull()
    expect(dataviz.body.references).toEqual([])
    const read = (p: Parameters<typeof ctx>[1]) => route(readSkill, p, { path: '/api/skills/weekly-report', params: { name: 'weekly-report' } })
    const page = { status: 200, body: { body: `Read the orders.\n\n${SECRET}`, updatedAt: { ms: NOW }, id: s.id, rev: 1, description: 'Writes the weekly-report.', visibility: 'private' } }
    // Private: its maker and an admin read it; another member and the Inhouse team (even under a grant) get 404.
    expect(await read(personPrincipal(DANA, 'member'))).toMatchObject(page)
    expect(await read(personPrincipal(ADMIN, 'admin'))).toMatchObject(page)
    for (const p of [personPrincipal(LEO, 'member'), inhouse]) {
      const r = await read(p as never)
      expect(r.status).toBe(404)
      expect(JSON.stringify(r.body)).not.toContain(SECRET)
    }
    await shared(s)
    const sharedPage = { ...page, body: { ...page.body, rev: 2, visibility: 'team' } }
    expect(await read(personPrincipal(LEO, 'member'))).toMatchObject(sharedPage)
    expect(await read(inhouse as never)).toMatchObject(sharedPage)
    for (const name of ['no-such-skill', '../pdf', 'PDF', '']) {
      expect((await route(readSkill, personPrincipal(LEO, 'member'), { path: `/api/skills/${encodeURIComponent(name)}`, params: { name } })).status, name).toBe(404)
    }
  })

  it('deletes at the rev: the maker and an admin, not another member (403 not_owner, or 404 for a private one), a stale rev is 409 with the skill as it is, an unknown id 404', async () => {
    const priv = await made(DANA, skill('private-report'))
    const s = await shared(await made(DANA, skill('weekly-report')))
    const del = (who: string, role: 'member' | 'admin', id: string, ifRev: number) =>
      route(deleteBrandSkill, personPrincipal(who, role), { method: 'POST', path: `/api/skills/brand/${id}/delete`, body: { ifRev }, params: { id } })
    expect(await del(LEO, 'member', s.id, s.rev)).toMatchObject({ status: 403, body: { error: { code: 'forbidden', reason: 'not_owner' } } })
    expect(await del(LEO, 'member', priv.id, 1)).toMatchObject({ status: 404 })
    expect(await del(DANA, 'member', s.id, 7)).toMatchObject({ status: 409, body: { error: { code: 'conflict', current: { n: 'weekly-report', rev: s.rev, canChange: true, visibility: 'team' } } } })
    expect((await del(DANA, 'member', 'bs_AAAAAAAAAAAAAAAAAAAAAA', 1)).status).toBe(404)
    expect((await del(DANA, 'member', 'not-an-id', 1)).status).toBe(404)
    expect(await del(ADMIN, 'admin', s.id, s.rev)).toMatchObject({ status: 200, body: { n: 'weekly-report', by: 'Dana Example' } })
    expect(await del(ADMIN, 'admin', priv.id, 1)).toMatchObject({ status: 200, body: { n: 'private-report', visibility: 'private' } })
    expect(await skillFiles(db, DANA)).toEqual([])
  })
})

describe('sharing (the store and route 87)', () => {
  const share = (who: string, role: 'member' | 'admin', id: string, body: unknown) =>
    route(setBrandSkillSharing, personPrincipal(who, role), { method: 'POST', path: `/api/skills/brand/${id}/sharing`, body, params: { id } })

  it('its maker shares it at the rev they saw and takes it back; each change bumps the rev and writes one line holding the id only', async () => {
    const s = await made(DANA)
    const on = await share(DANA, 'member', s.id, { visibility: 'team', ifRev: 1 })
    expect(on).toMatchObject({ status: 200, body: { n: 'weekly-report', by: 'Dana Example', visibility: 'team', rev: 2, canChange: true } })
    const off = await share(DANA, 'member', s.id, { visibility: 'private', ifRev: 2 })
    expect(off).toMatchObject({ status: 200, body: { visibility: 'private', rev: 3 } })
    const lines = await auditLines()
    expect(lines.map(l => [l.actor_id, l.action, l.target_kind, l.target_id])).toEqual([
      [DANA, 'brand_skill.created', 'brand_skill', s.id], [DANA, 'brand_skill.shared', 'brand_skill', s.id], [DANA, 'brand_skill.unshared', 'brand_skill', s.id],
    ])
    for (const l of lines) {
      expect(JSON.parse(l.args_json!)).toEqual({ skillId: s.id })
      for (const word of [SECRET, 'weekly-report', 'Writes the']) expect(l.args_json).not.toContain(word)
    }
    // The text and its date are as they were: only the sharing changed.
    expect(await stores.brandSkills.get('weekly-report', ALL)).toMatchObject({ body: `Read the orders.\n\n${SECRET}`, updated_at_ms: NOW, updated_by: DANA })
  })

  it("an admin shares a member's skill and turns a team skill off (back to Just me); another member can't, and sees nothing of a private one", async () => {
    const s = await made(DANA)
    expect(await share(LEO, 'member', s.id, { visibility: 'team', ifRev: 1 })).toMatchObject({ status: 404 })
    expect(await share(ADMIN, 'admin', s.id, { visibility: 'team', ifRev: 1 })).toMatchObject({ status: 200, body: { visibility: 'team', rev: 2 } })
    expect(await share(LEO, 'member', s.id, { visibility: 'private', ifRev: 2 })).toMatchObject({ status: 403, body: { error: { code: 'forbidden', reason: 'not_owner' } } })
    expect(await share(ADMIN, 'admin', s.id, { visibility: 'private', ifRev: 2 })).toMatchObject({ status: 200, body: { visibility: 'private', rev: 3, by: 'Dana Example' } })
    expect((await auditLines()).map(l => [l.actor_id, l.action])).toEqual([[DANA, 'brand_skill.created'], [ADMIN, 'brand_skill.shared'], [ADMIN, 'brand_skill.unshared']])
    // Back to Just me: Dana's again alone, and her agent may change it once more.
    expect(await skillFiles(db, LEO)).toEqual([])
    expect(await saveSkill(db, skill('weekly-report', { body: 'Dana again.' }), at(DANA))).toMatchObject({ ok: { rev: 4 } })
  })

  it('binds to the version shown on the page: route 84 gives its rev; an agent save since then makes that rev a 409, and nothing is shared', async () => {
    const s = await made(DANA)
    const page = await route(readSkill, personPrincipal(DANA, 'member'), { path: '/api/skills/weekly-report', params: { name: 'weekly-report' } })
    expect(page.body).toMatchObject({ id: s.id, rev: 1, visibility: 'private' })
    // Another chat's agent saves a new version after the person read the page.
    await saveSkill(db, skill('weekly-report', { body: 'A later version.' }), at(DANA))
    const before = await auditLines()
    expect(await share(DANA, 'member', page.body.id, { visibility: 'team', ifRev: page.body.rev })).toMatchObject({ status: 409, body: { error: { code: 'conflict', current: { rev: 2, visibility: 'private' } } } })
    expect(await skillFiles(db, LEO)).toEqual([])
    expect(await auditLines()).toEqual(before)
  })

  it('a no-op share answers only at the rev asked: an edit between its two reads is a conflict, never rev N+1 for rev N', async () => {
    const s = await shared(await made(DANA))
    // The store reads the row, then reads it again to answer; another chat's save lands between the two.
    const racing = new Proxy(db, {
      get(target, key) {
        const v = Reflect.get(target, key) as unknown
        if (key !== 'prepare') return typeof v === 'function' ? v.bind(target) : v
        return (sql: string) => {
          const stmt = target.prepare(sql)
          if (!sql.startsWith('SELECT s.*')) return stmt
          return { bind: (...b: unknown[]) => { const bound = stmt.bind(...b); return { first: async (...a: unknown[]) => { await target.prepare('UPDATE brand_skills SET rev = rev + 1 WHERE id = ?').bind(s.id).run(); return (bound.first as (...x: unknown[]) => Promise<unknown>)(...a) } } } }
        }
      },
    })
    const o = await setSkillVisibility(racing, { id: s.id, visibility: 'team', ifRev: s.rev }, at(DANA))
    expect(o).not.toHaveProperty('ok')
    expect(o).toMatchObject({ conflict: { id: s.id } })
  })

  it('asking for the state it already has at that rev changes nothing and writes no line; a removed admin, an unknown id or a bad body is refused', async () => {
    const s = await shared(await made(DANA))
    const before = await auditLines()
    expect(await share(DANA, 'member', s.id, { visibility: 'team', ifRev: s.rev })).toMatchObject({ status: 200, body: { visibility: 'team', rev: s.rev } })
    expect(await setSkillVisibility(db, { id: s.id, visibility: 'private', ifRev: s.rev }, at(GONE_ADMIN))).toEqual({ refused: 'not_owner' })
    expect((await share(DANA, 'member', 'bs_AAAAAAAAAAAAAAAAAAAAAA', { visibility: 'team', ifRev: 1 })).status).toBe(404)
    expect((await share(DANA, 'member', 'not-an-id', { visibility: 'team', ifRev: 1 })).status).toBe(404)
    for (const body of [{ visibility: 'everyone', ifRev: s.rev }, { visibility: 'team' }, { visibility: 'team', ifRev: 0 }, { visibility: 'team', ifRev: s.rev, by: ADMIN }]) {
      expect((await share(DANA, 'member', s.id, body)).status, JSON.stringify(body)).toBe(400)
    }
    expect(await readRow('weekly-report')).toMatchObject({ rev: s.rev })
    expect(await auditLines()).toEqual(before)
  })
})

describe("loading a run's skills (skillFiles)", () => {
  it("a person's run carries the team's and their own private ones; another person's and a routine's run never carry a private one", async () => {
    await made(DANA, skill('dana-private'))
    await shared(await made(DANA, skill('dana-team')))
    await made(LEO, skill('leo-private'))
    await made(ADMIN, skill('admin-private'))
    const loaded = async (owner: string) => (await skillFiles(db, owner)).map(f => f.name)
    expect(await loaded(DANA)).toEqual(['dana-private', 'dana-team'])
    expect(await loaded(LEO)).toEqual(['dana-team', 'leo-private'])
    // An admin sees every skill on the page, but runs only the team's and their own.
    expect(await loaded(ADMIN)).toEqual(['admin-private', 'dana-team'])
    expect(await loaded('m_system')).toEqual(['dana-team'])
    expect(await loaded('m_bs_ih')).toEqual(['dana-team'])
  })
})

describe('person deletion (members.pseudonymise)', () => {
  /** A row as it can stand: a team skill made and changed by people (before 0880, an admin could change it in a chat). */
  const row = async (name: string, by: string, editor: string, visibility: 'private' | 'team') => {
    await db.prepare("INSERT INTO brand_skills (id, name, description, body, created_by, created_at_ms, updated_by, updated_at_ms, rev, visibility) VALUES (?, ?, 'Does it.', 'Steps.', ?, ?, ?, ?, 2, ?)")
      .bind(`bs_${name.replaceAll('-', '').padEnd(22, 'A').slice(0, 22)}`, name, by, NOW, editor, NOW, visibility).run()
    return (await db.prepare('SELECT * FROM brand_skills WHERE name = ?').bind(name).first<BrandSkillRow>())!
  }

  it("deletes the person's private skills; keeps their team skills with the links to them cleared, shown as made by \"a former member\", that only admins can share or delete", async () => {
    const FORMER = 'm_bs_former'
    await db.prepare(
      "INSERT INTO members (id, kind, role, status, name, email_norm, subject, created_at_ms) VALUES (?, 'person', 'admin', 'active', 'Former Maker', 'former@example.test', 'sub_former', 0) ON CONFLICT (id) DO UPDATE SET role = 'admin', name = 'Former Maker', email_norm = 'former@example.test', subject = 'sub_former', status = 'active', pseudonymised_at_ms = NULL, removed_at_ms = NULL",
    ).bind(FORMER).run()

    await made(FORMER, skill('former-private'))
    const madeByFormer = await shared(await made(FORMER, skill('former-only')))
    const editedByAdmin = await row('former-then-admin', FORMER, ADMIN, 'team')
    const editedByFormer = await row('admin-then-former', ADMIN, FORMER, 'team')
    await made(ADMIN, skill('admin-only'))
    await made(DANA, skill('dana-private'))

    const auditBefore = await lastLineId(db)
    expect(await stores.members.pseudonymise(FORMER, at(ADMIN))).toMatchObject({ ok: { id: FORMER, name: 'Former member' } })
    expect(await lastLineId(db)).toBe(auditBefore)

    // Refused pseudonymisation (last active admin) changes no brand skill.
    expect(await stores.members.pseudonymise(ADMIN, at(ADMIN))).toEqual({ refused: 'last_admin' })

    // The private one is gone; every team skill stays live and runnable; all references to the deleted person are NULL.
    expect(await readRow('former-private')).toBeNull()
    expect((await skillFiles(db, LEO)).map(f => f.name)).toEqual(['admin-then-former', 'former-only', 'former-then-admin'])
    expect((await db.prepare('SELECT name FROM brand_skills ORDER BY name').all<{ name: string }>()).results.map(r => r.name))
      .toEqual(['admin-only', 'admin-then-former', 'dana-private', 'former-only', 'former-then-admin'])
    expect(await readRow('former-only')).toEqual({ created_by: null, updated_by: null, rev: 2 })
    expect(await readRow('former-then-admin')).toEqual({ created_by: null, updated_by: ADMIN, rev: 2 })
    expect(await readRow('admin-then-former')).toEqual({ created_by: ADMIN, updated_by: null, rev: 2 })
    expect(await readRow('admin-only')).toEqual({ created_by: ADMIN, updated_by: ADMIN, rev: 1 })

    // Routes 79 and 84: lists "a former member", and only active admins have canChange: true.
    const asMember = (await route(listSkills, personPrincipal(LEO, 'member'), { path: '/api/skills' })).body as { n: string; by: string; canChange?: boolean }[]
    expect(asMember.find(s => s.n === 'former-only')).toMatchObject({ by: 'a former member', mine: true, canChange: false })
    expect(asMember.find(s => s.n === 'former-then-admin')).toMatchObject({ by: 'a former member', mine: true, canChange: false })
    expect(asMember.find(s => s.n === 'admin-then-former')).toMatchObject({ by: 'Test person', mine: true, canChange: false })
    const asFormer = (await route(listSkills, personPrincipal(FORMER, 'member'), { path: '/api/skills' })).body as { n: string; canChange?: boolean }[]
    expect(asFormer.find(s => s.n === 'former-only')?.canChange).toBe(false)
    const asAdmin = (await route(listSkills, personPrincipal(ADMIN, 'admin'), { path: '/api/skills' })).body as { n: string; by: string; canChange?: boolean }[]
    expect(asAdmin.find(s => s.n === 'former-only')).toMatchObject({ by: 'a former member', canChange: true, madeByMe: false, makerLeft: true })
    expect(asAdmin.find(s => s.n === 'admin-then-former')).toMatchObject({ madeByMe: true, makerLeft: false })
    const noGrantInhouse = { ...inhouse, grant: null }
    const asInhouse = (await route(listSkills, noGrantInhouse as never, { path: '/api/skills' })).body as { n: string; by: string; canChange?: boolean }[]
    expect(asInhouse.find(s => s.n === 'former-only')).toMatchObject({ by: 'a former member', canChange: false })

    // Nobody changes it in a chat; only admins can share or delete a skill whose maker's data was deleted.
    expect(await saveSkill(db, skill('former-only', { body: 'Member edit.' }), at(LEO))).toEqual({ refused: 'shared' })
    expect(await saveSkill(db, skill('former-only', { body: 'Admin edit.' }), at(ADMIN))).toEqual({ refused: 'shared' })
    expect(await deleteSkill(db, { id: madeByFormer.id, ifRev: 2 }, at(LEO))).toEqual({ refused: 'not_owner' })
    expect(await deleteSkill(db, { id: madeByFormer.id, ifRev: 2 }, at(FORMER))).toEqual({ refused: 'not_owner' })
    expect(await setSkillVisibility(db, { id: madeByFormer.id, visibility: 'private', ifRev: 2 }, at(LEO))).toEqual({ refused: 'not_owner' })
    // It can't go back to Just me (it would load for nobody): the admin hears to delete it instead, and nothing changes.
    const before = await lastLineId(db)
    expect(await setSkillVisibility(db, { id: madeByFormer.id, visibility: 'private', ifRev: 2 }, at(ADMIN))).toEqual({ refused: 'no_owner' })
    const turnOff = await route(setBrandSkillSharing, personPrincipal(ADMIN, 'admin'), { method: 'POST', path: `/api/skills/brand/${madeByFormer.id}/sharing`, body: { visibility: 'private', ifRev: 2 }, params: { id: madeByFormer.id } })
    expect(turnOff).toMatchObject({ status: 403, body: { error: { code: 'forbidden', reason: 'no_owner' } } })
    expect(await readRow('former-only')).toEqual({ created_by: null, updated_by: null, rev: 2 })
    expect(await lastLineId(db)).toBe(before)
    expect(BRAND_SKILL_NO_OWNER_TEXT).toContain('delete it')
    expect(await deleteSkill(db, { id: madeByFormer.id, ifRev: 2 }, at(ADMIN))).toMatchObject({ ok: { id: madeByFormer.id } })
    expect(await deleteSkill(db, { id: editedByAdmin.id, ifRev: 2 }, at(ADMIN))).toMatchObject({ ok: { id: editedByAdmin.id } })
    expect(await deleteSkill(db, { id: editedByFormer.id, ifRev: 2 }, at(ADMIN))).toMatchObject({ ok: { id: editedByFormer.id } })
  })
})
