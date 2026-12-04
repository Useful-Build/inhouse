// A turn's start carries the brand's own skills (P6a brand skills), read from D1 at each placement and never stored on
// the turn. Ways it could fail, written first: the start leaves them out, carries a stale set (read when the turn was
// built, not when it's placed), stores them in `start_json` (too big for a row at their cap), or sends an empty list
// instead of none; or (Stage 2 A1) it carries another person's private skill instead of only the team's and the turn
// owner's own.
import { env } from 'cloudflare:workers'
import { describe, expect, it, vi } from 'vitest'
import { MEMBER, inAgent, settle } from '../../testing/brand-agent/core-harness.ts'
import { saveSkill, setSkillVisibility } from '../../brand-skills/store.ts'

const db = env.DB
const NOW = 1_800_000_000_000
const OTHER = 'm_ba_other'
const save = async (name: string, body: string, by = MEMBER) => {
  const o = await saveSkill(db, { name, description: `Does ${name}.`, body }, { actorId: by, requestId: `req-ba-${name}-${body.length}`, nowMs: NOW })
  if (!('ok' in o)) throw new Error(JSON.stringify(o))
  return o.ok
}

describe("the brand's skills on a turn's start", () => {
  it('none: no brandSkills field; some: exactly them, as they are at the placement, and never in start_json', () => inAgent(async h => {
    for (const id of [MEMBER, OTHER]) await db.prepare("INSERT INTO members (id, kind, role, status, name, created_at_ms) VALUES (?, 'person', 'member', 'active', 'Owner', 0) ON CONFLICT (id) DO NOTHING").bind(id).run()
    await db.prepare('DELETE FROM brand_skills').run()
    const starts = () => h.pool.calls.filter(c => c.method === 'place').map(c => c.args[0] as Record<string, unknown>)

    await h.submit('c1', 'key-bs001')
    await settle()
    expect(starts()[0]).not.toHaveProperty('brandSkills')

    await save('weekly-report', 'Read the orders.')
    await save('returns-check', 'Read the returns.')
    await save('old-skill', 'Previously valid.')
    // Another person's: their private one never reaches this owner's turn; the one they shared does.
    await save('other-private', 'Not for the owner.', OTHER)
    const team = await save('other-team', 'Shared with the team.', OTHER)
    expect(await setSkillVisibility(db, { id: team.id, visibility: 'team', ifRev: team.rev }, { actorId: OTHER, requestId: 'req-ba-share', nowMs: NOW })).toHaveProperty('ok')
    const bad = await db.prepare("UPDATE brand_skills SET body = ? WHERE name = 'old-skill' RETURNING id").bind('---\nallowed-tools: Bash\n---').first<{ id: string }>()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await h.submit('c2', 'key-bs002')
      await settle()
      expect(warn).toHaveBeenCalledWith({ event: 'brand_skill_invalid', skillId: bad!.id })
    } finally {
      warn.mockRestore()
    }
    expect(starts()[1]!.brandSkills).toEqual([
      { name: 'other-team', description: 'Does other-team.', body: 'Shared with the team.' },
      { name: 'returns-check', description: 'Does returns-check.', body: 'Read the returns.' },
      { name: 'weekly-report', description: 'Does weekly-report.', body: 'Read the orders.' },
    ])
    const stored = h.sql.exec('SELECT start_json FROM turns').toArray().map(r => String(r.start_json))
    for (const s of stored) expect(s).not.toContain('Read the orders.')
    await db.prepare('DELETE FROM brand_skills').run()
  }))
})
