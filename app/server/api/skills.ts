// The skills routes. Route 79, `GET /api/skills` (P6a W3): the skills the agent has, ours and then the brand's own, in
// the page's `SkillDef` shape. Route 84, `GET /api/skills/:name`: one skill's instructions. Route 85,
// `POST /api/skills/brand/:id/delete` `{ ifRev }`: its maker or an admin deletes a brand skill (P6a brand skills, master
// plan standing decision 6). Route 87, `POST /api/skills/brand/:id/sharing` `{ visibility, ifRev }` (Stage 2 A1): its
// maker or an admin shares it with the team or takes it back. The matrix says who may call each; who may delete or share
// a skill is the store's, in its statement.
//
// Which brand skills a reader sees (routes 79 and 84, and a refusal's `current`): a member the team's and their own; an
// admin every one, each with its owner (`by`) and `visibility`; the Inhouse team the team's only. A private skill is
// its maker's until a person shares it, so the Inhouse team never reads one.
import { BrandSkillIdSchema } from '../../shared/contract/audit.ts'
import { BrandSkillDeleteInputSchema, BrandSkillSharingInputSchema, SkillDefSchema, SkillPageSchema, SkillPageV1Schema } from '../../shared/contract/skill.ts'
import type { SkillReference } from '../../shared/contract/skill.ts'
import { ENGINE_SKILL_LINE, SKILL_PAGE_HEADER, SKILL_PAGE_SHAPE } from '../../shared/protocol/skill-page.ts'
import type { SkillDef } from '../../shared/contract/skill.ts'
import { REASON } from '../../shared/contract/error-codes.ts'
import { brandSkillNameProblem } from '../../shared/protocol/brand-skills.ts'
import { z } from 'zod'
import { readBody, storesOf, writer } from '../db/handler-kit.ts'
import type { ApiCtx } from '../db/handler-kit.ts'
import { apiError, apiJson } from '../http.ts'
import type { Handler } from '../routes.ts'
import type { BrandSkillListed, SkillReader } from '../brand-skills/store.ts'
import { SKILLS } from '../skills/list.ts'
import { ourSkillPage, ourSkillVersion } from '../skills/pages.ts'

const SkillsAnswerSchema = z.array(SkillDefSchema)
const instant = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })

/** Who may change a brand skill: a person who made it, or an admin (when its maker's data is cleared, only admins). The Inhouse team reads them, and changes none. */
const changerOf = (c: ApiCtx): ((s: BrandSkillListed) => boolean) => {
  const p = c.principal
  if (p.kind !== 'person') return () => false
  return s => p.role === 'admin' || s.created_by === p.memberId
}

/** Whose brand skills the caller sees: an admin every one; a member the team's and their own; the Inhouse team the team's. */
const readerOf = (c: ApiCtx): SkillReader => {
  const p = c.principal
  if (p.kind !== 'person') return { all: false, ownerId: null }
  return p.role === 'admin' ? { all: true } : { all: false, ownerId: p.memberId }
}

/** The caller's member id, or null for the Inhouse team: `madeByMe` compares ids, never names (two people can share a name). */
const memberIdOf = (c: ApiCtx): string | null => (c.principal.kind === 'person' ? c.principal.memberId : null)

/** A brand skill as the Skills page lists it: its owner (`by`), whether the reader made it, its sharing and its rev. */
export const brandSkillDef = (s: BrandSkillListed, canChange: boolean, memberId: string | null): SkillDef => ({
  n: s.name, d: s.description, icon: 'menu_book', need: 0, by: s.creator_name ?? 'a former member', used: '', mine: true,
  updatedAt: instant(s.updated_at_ms), id: s.id, rev: s.rev, canChange, visibility: s.visibility,
  madeByMe: memberId !== null && s.created_by === memberId, makerLeft: s.creator_name === null,
})

/** Route 79: ours (from their files), then the brand's own the caller sees, by name. */
export const listSkills: Handler = async c => {
  if (new URL(c.request.url).search !== '') return apiError('invalid')
  const may = changerOf(c)
  const brand = await storesOf(c).brandSkills.list(readerOf(c))
  const ours = await Promise.all(SKILLS.map(async s => ({ ...s, version: await ourSkillVersion(s.n) })))
  return apiJson(SkillsAnswerSchema.parse([...ours, ...brand.map(s => brandSkillDef(s, may(s), memberIdOf(c)))]))
}

/**
 * Route 84: one skill's instructions (no frontmatter; null for dataviz) and reference files, the tools it reads (none of ours reads a connected tool) and when it last changed.
 * The page's own client sends `SKILL_PAGE_HEADER`: it gets that shape. A tab opened before reference files came in has a strict
 * parser that wants a string body and refuses `references` (even empty), so it is answered in the first shape: dataviz's
 * body is the one engine line, no references.
 */
export const readSkill: Handler = async c => {
  if (new URL(c.request.url).search !== '') return apiError('invalid')
  const modern = c.request.headers.get(SKILL_PAGE_HEADER) === SKILL_PAGE_SHAPE
  const answer = ({ references, version, ...p }: { body: string | null; references?: SkillReference[]; version?: string; tools: string[]; updatedAt: ReturnType<typeof instant> } & Record<string, unknown>) =>
    apiJson(modern ? SkillPageSchema.parse({ ...p, references, version }) : SkillPageV1Schema.parse({ ...p, body: p.body ?? ENGINE_SKILL_LINE }))
  const name = c.params.name ?? ''
  const ours = ourSkillPage(name)
  if (ours) return answer({ body: ours.body, references: ours.references, version: await ourSkillVersion(name), tools: [], updatedAt: instant(ours.changedAtMs) })
  if (brandSkillNameProblem(name) !== null) return apiError('not_found')
  const s = await storesOf(c).brandSkills.get(name, readerOf(c))
  if (!s) return apiError('not_found')
  // The id and rev the sharing click sends (route 87), so it shares the version read here.
  return answer({ body: s.body, tools: [], updatedAt: instant(s.updated_at_ms), id: s.id, rev: s.rev, description: s.description, visibility: s.visibility })
}

/** Route 85: a brand skill at the rev last read. Unknown id 404 before who may; a stale rev is a conflict with the skill as it is. */
export const deleteBrandSkill: Handler = async c => {
  const id = BrandSkillIdSchema.safeParse(c.params.id)
  if (!id.success) return apiError('not_found')
  const body = await readBody(c.request, BrandSkillDeleteInputSchema)
  if ('error' in body) return body.error
  const o = await storesOf(c).brandSkills.remove({ id: id.data, ifRev: body.ok.ifRev }, writer(c))
  if ('ok' in o) return apiJson(brandSkillDef(o.ok, true, memberIdOf(c)))
  if ('conflict' in o) return conflictWith(c, o.conflict.name, id.data)
  if (o.refused === 'not_found') return apiError('not_found')
  return apiError('forbidden', { reason: 'not_owner' })
}

/** A stale rev's conflict, with the skill as it is now when the caller still sees it under the same id. */
async function conflictWith(c: ApiCtx, name: string, id: string) {
  const now = await storesOf(c).brandSkills.get(name, readerOf(c))
  return apiError('conflict', { current: now?.id === id ? brandSkillDef(now, changerOf(c)(now), memberIdOf(c)) : null })
}

/**
 * Route 87: shares a brand skill with the team or takes it back, at the rev the person saw. Never an agent tool. The
 * answer is the skill as it is now. Unknown id (or another person's private skill) 404 before who may; a stale rev is a
 * conflict with the skill as it is; a team skill whose maker's data is deleted can't go back to Just me (403 `no_owner`,
 * `BRAND_SKILL_NO_OWNER_TEXT`: delete it instead).
 */
export const setBrandSkillSharing: Handler = async c => {
  const id = BrandSkillIdSchema.safeParse(c.params.id)
  if (!id.success) return apiError('not_found')
  const body = await readBody(c.request, BrandSkillSharingInputSchema)
  if ('error' in body) return body.error
  const o = await storesOf(c).brandSkills.share({ id: id.data, visibility: body.ok.visibility, ifRev: body.ok.ifRev }, writer(c))
  if ('ok' in o) return apiJson(brandSkillDef(o.ok, true, memberIdOf(c)))
  if ('conflict' in o) return conflictWith(c, o.conflict.name, id.data)
  if (o.refused === 'not_found') return apiError('not_found')
  if (o.refused === 'no_owner') return apiError('forbidden', { reason: 'no_owner' })
  // S-34: a cap (the page says which, in `shared/protocol/skill-caps.ts`'s words).
  if (o.refused === 'team_limit') return apiError('invalid', { reason: REASON.teamSkillLimit })
  if (o.refused === 'private_limit') return apiError('invalid', { reason: REASON.privateSkillLimit })
  if (o.refused === 'run_limit') return apiError('invalid', { reason: REASON.skillsRunLimit })
  if (o.refused === 'too_large') return apiError('invalid', { reason: REASON.skillsTooLarge })
  return apiError('forbidden', { reason: 'not_owner' })
}
