// The skill caps (S-34) under generated mixes of team and private skills, through the store. Invariants, written first:
//  P1. whatever people save, share, take back and delete, in any order: the team never has more than 25 skills, and no
//      person has more than 10 private ones;
//  P2. a run's skills (the team's plus the person's own private ones: `skillFiles`) never pass 384 KiB together, for
//      every person at every step, so `BrandSkillFiles` (the run start's wire rule) always accepts them;
//  P3. a refused write changes nothing: the rows (rev included) are as they were.
import { env } from 'cloudflare:workers'
import { fc, it } from '@fast-check/vitest'
import { beforeAll, describe, expect } from 'vitest'
import { BRAND_PRIVATE_SKILLS_MAX, BRAND_SKILLS_BYTES_MAX, BRAND_TEAM_SKILLS_MAX, BrandSkillFiles, brandSkillBytes } from '../../shared/protocol/brand-skills.ts'
import { deleteSkill, saveSkill, setSkillVisibility, skillFiles } from './store.ts'

const db = env.DB
const PEOPLE = ['m_cap_a', 'm_cap_b', 'm_cap_c'] as const
const NOW = 1_800_000_000_000
let seq = 0
const at = (actorId: string) => ({ actorId, requestId: `req-cap-${++seq}`, nowMs: NOW })

beforeAll(async () => {
  for (const id of PEOPLE) {
    await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', ?, 'active', ?, 0) ON CONFLICT (id) DO NOTHING").bind(id, id === 'm_cap_c' ? 'admin' : 'member', id).run()
  }
})

// A body is short, medium (6,000 characters) or at the 24,000 cap in three-byte characters, so the byte cap is reached.
const BODY = { small: 'Short.', medium: 'm'.repeat(6_000), big: '€'.repeat(24_000) } as const
const op = fc.oneof(
  { weight: 5, arbitrary: fc.record({ kind: fc.constant('save' as const), who: fc.nat(PEOPLE.length - 1), size: fc.constantFrom('small', 'medium', 'big', 'big', 'big') }) },
  { weight: 4, arbitrary: fc.record({ kind: fc.constant('share' as const), who: fc.nat(PEOPLE.length - 1), pick: fc.nat(99), to: fc.constantFrom('team', 'team', 'team', 'private') }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('delete' as const), who: fc.nat(PEOPLE.length - 1), pick: fc.nat(99) }) },
)

type Row = { id: string; name: string; created_by: string; visibility: string; rev: number }
const rows = async () => (await db.prepare('SELECT id, name, created_by, visibility, rev FROM brand_skills ORDER BY id').all<Row>()).results

describe('skill caps under any mix (property)', () => {
  it.prop([fc.array(op, { minLength: 30, maxLength: 60 })], { numRuns: 20 })('keeps the counts and every run within the caps (P1, P2, P3)', async ops => {
    await db.prepare('DELETE FROM brand_skills').run()
    let made = 0 // every save is a new skill: changing one is the store tests'
    for (const o of ops) {
      const who = PEOPLE[o.who]!
      const before = await rows()
      let refused = false
      if (o.kind === 'save') {
        const body = BODY[o.size]
        const r = await saveSkill(db, { name: `${who.slice(6)}-skill-${++made}`, description: 'Does a thing.', body }, at(who))
        refused = 'refused' in r
      } else if (before.some(r => r.created_by === who)) {
        // The person's own skills: sharing and deleting are the maker's.
        const mine = before.filter(r => r.created_by === who)
        const row = mine[o.pick % mine.length]!
        if (o.kind === 'delete') refused = !('ok' in (await deleteSkill(db, { id: row.id, ifRev: row.rev }, at(who))))
        else {
          const r = await setSkillVisibility(db, { id: row.id, visibility: o.to, ifRev: row.rev }, at(who))
          refused = !('ok' in r)
        }
      }
      const after = await rows()
      if (refused) {
        expect(after).toEqual(before)
        continue
      }
      expect(after.filter(r => r.visibility === 'team').length).toBeLessThanOrEqual(BRAND_TEAM_SKILLS_MAX)
      for (const p of PEOPLE) {
        expect(after.filter(r => r.visibility === 'private' && r.created_by === p).length).toBeLessThanOrEqual(BRAND_PRIVATE_SKILLS_MAX)
        const files = await skillFiles(db, p)
        expect(files.reduce((n, f) => n + brandSkillBytes(f), 0)).toBeLessThanOrEqual(BRAND_SKILLS_BYTES_MAX)
        expect(BrandSkillFiles.safeParse(files).success).toBe(true)
      }
    }
  }, 120_000)
})
