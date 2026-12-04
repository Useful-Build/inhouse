// The Skills page over HTTP (routes 79, 84, 85 and 87; P6a W3 and brand skills): the skills the agent has, one skill's
// instructions, deleting a brand skill, and sharing it. Plain request builders (no zod here: the entry's size budget); the transport
// parses each answer through the shared schema.
import type { BrandSkillVisibility, SkillDef, SkillPage } from '../../../shared/contract/skill'
import { SKILL_PAGE_HEADER, SKILL_PAGE_SHAPE } from '../../../shared/protocol/skill-page'
import type { Contract, Transport } from './transport'

/** Route 79: dataviz and ours, then the brand's own. */
export const readSkills = (http: Transport): Promise<SkillDef[]> => http.call({ method: 'GET', path: '/api/skills', schema: 'skills' })

/** Route 84: a skill's instructions (no frontmatter), the tools it reads and when it last changed. */
export const readSkillPage = (http: Transport, name: string): Promise<SkillPage> =>
  http.call({ method: 'GET', path: `/api/skills/${encodeURIComponent(name)}`, schema: 'skillPage', headers: { [SKILL_PAGE_HEADER]: SKILL_PAGE_SHAPE } })

/** Route 85: a brand skill, at the rev last read. */
export const postSkillDelete = (http: Transport, k: Contract, id: string, ifRev: number): Promise<SkillDef> =>
  http.call({ method: 'POST', path: `/api/skills/brand/${encodeURIComponent(id)}/delete`, schema: 'skill', json: k.BODIES.skillDelete.parse({ ifRev }) })

/** Route 87 (Stage 2 A1): shares a brand skill with the team or takes it back, at the rev of the version the person read. */
export const postSkillSharing = (http: Transport, k: Contract, id: string, visibility: BrandSkillVisibility, ifRev: number): Promise<SkillDef> =>
  http.call({ method: 'POST', path: `/api/skills/brand/${encodeURIComponent(id)}/sharing`, schema: 'skill', json: k.BODIES.skillSharing.parse({ visibility, ifRev }) })
