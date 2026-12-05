// Skills the agent has, and the ones it suggests.
import { z } from 'zod'
import { InstantSchema, StageIndexSchema } from './common.ts'

/** One saved version of a skill: who changed it, when, and their one-line note. */
export const SkillVersionSchema = z.object({ by: z.string(), at: InstantSchema, note: z.string() })
export type SkillVersion = z.infer<typeof SkillVersionSchema>

/** A brand skill's sharing (Stage 2 A1): `private` ("Just me") or `team` ("Whole team"). */
export const BrandSkillVisibilitySchema = z.enum(['private', 'team'])
export type BrandSkillVisibility = z.infer<typeof BrandSkillVisibilitySchema>

/** One reference file of a skill (U-09): its path under the skill's folder, its title (its first heading, else the path) and its text. */
export const SkillReferenceSchema = z.strictObject({ path: z.string(), title: z.string(), body: z.string() })
export type SkillReference = z.infer<typeof SkillReferenceSchema>

export const SkillDefSchema = z.object({
  n: z.string(), d: z.string(), icon: z.string(), need: StageIndexSchema, by: z.string(), used: z.string(), mine: z.boolean().optional(),
  // The skill's page. Each is optional: without them the page shows its header and side rail only.
  /**
   * The skill's instructions as markdown (a SKILL.md; any frontmatter is stripped when it's shown). Missing: not read yet.
   * Null: read, and it has none to show (none today: kept so a page from an older server still parses).
   */
  body: z.string().nullable().optional(),
  /** Its reference files (route 84), once read: collapsed sections under the instructions. */
  references: z.array(SkillReferenceSchema).optional(),
  /** The tools it reads, by tool key (`shopify`). */
  tools: z.array(z.string()).optional(),
  /** When it last changed. */
  updatedAt: InstantSchema.optional(),
  /**
   * One of ours: what its page serves, as a hash (`ourSkillVersion`), apart from the date shown. A tab holding instructions
   * reads them again when it changes, so a same-day edit or a reference-only edit reaches it. A brand skill has none (its rev is its version).
   */
  version: z.string().optional(),
  /** An ask that uses it, for the page's try-it composer. */
  example: z.string().optional(),
  /** The routines that use it, by routine id. */
  routines: z.array(z.string()).optional(),
  /** Its saved versions, newest first. */
  versions: z.array(SkillVersionSchema).optional(),
  // A brand skill (`mine`, P6a): its id and revision (routes 85 and 87 act at that rev), and whether the reader may change,
  // delete or share it (its maker or an admin).
  id: z.string().optional(),
  rev: z.number().int().min(1).optional(),
  canChange: z.boolean().optional(),
  /**
   * A brand skill's sharing (Stage 2 A1): `private` loads only in its maker's chats (`by`), `team` in everyone's and in
   * routine runs. A member lists the team's and their own; an admin lists every one.
   */
  visibility: BrandSkillVisibilitySchema.optional(),
  /** A brand skill the reader made (its `created_by` is the reader): "Only you" and "Edit in a chat" go by this, never by name. */
  madeByMe: z.boolean().optional(),
  /** A brand skill whose maker's data is deleted (`by` reads "a former member"): a team one can't go back to private. */
  makerLeft: z.boolean().optional(),
})
export type SkillDef = z.infer<typeof SkillDefSchema>

/**
 * Route 84, `GET /api/skills/:name`: a skill's instructions (no frontmatter) and reference files, the tools it reads and when it last changed.
 * A brand skill's answer also carries its id, rev, description and sharing (Stage 2 A1): the Skills page's sharing click
 * sends this rev to route 87, so it shares exactly the version the person read here.
 */
export const SkillPageSchema = z.strictObject({
  /** The instructions, or null when the skill has none to show (none today: the engine's dataviz is off; kept for an older server's answer). */
  body: z.string().nullable(), tools: z.array(z.string()), updatedAt: InstantSchema,
  /** One of ours: the content version route 79 lists for it (see `SkillDefSchema.version`). */
  version: z.string().optional(),
  /** Its reference files, by path (U-09). None for a brand skill until the store keeps them (U-09b). */
  references: z.array(SkillReferenceSchema).default([]),
  id: z.string().optional(), rev: z.number().int().min(1).optional(), description: z.string().optional(), visibility: BrandSkillVisibilitySchema.optional(),
})
export type SkillPage = z.infer<typeof SkillPageSchema>

/**
 * Route 84 as it was before reference files: the shape a tab opened before that deploy parses (strictly: a string body, no
 * `references`). The server answers a client that doesn't send `SKILL_PAGE_HEADER` in this shape; it goes when no such tab can be open.
 * TODO (2026-12-05): remove this schema, its use in server/api/skills.ts and `SKILL_PAGE_HEADER` after one release (target: the release after 2026-12-05). See FEATURE_MAP.md.
 */
export const SkillPageV1Schema = z.strictObject({
  body: z.string(), tools: z.array(z.string()), updatedAt: InstantSchema,
  id: z.string().optional(), rev: z.number().int().min(1).optional(), description: z.string().optional(), visibility: BrandSkillVisibilitySchema.optional(),
})

/** Route 85, `POST /api/skills/brand/:id/delete`: the brand skill at the revision last read. */
export const BrandSkillDeleteInputSchema = z.strictObject({ ifRev: z.number().int().min(1).max(999_999_999) })

/**
 * Route 87, `POST /api/skills/brand/:id/sharing` (Stage 2 A1): a person shares a brand skill with the team or takes it
 * back, at the revision they saw, so the click shares exactly that version.
 */
export const BrandSkillSharingInputSchema = z.strictObject({ visibility: BrandSkillVisibilitySchema, ifRev: z.number().int().min(1).max(999_999_999) })

export { BRAND_SKILL_NO_OWNER_TEXT } from './error-codes.ts'

export const SkillSuggestionSchema = z.object({ n: z.string(), d: z.string(), icon: z.string() })
export type SkillSuggestion = z.infer<typeof SkillSuggestionSchema>
