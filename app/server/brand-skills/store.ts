// Brand skills (0471_brand_skills.sql). Each write is one batch: the row's
// statement, with every rule that can race in its own WHERE (who may change it, its rev, the team's 25 shared skills, a
// person's 10 private ones and the 384 KiB one run carries), then its audit line guarded on the row this very write stamped, so a refused write changes nothing and
// writes no line. The audit detail holds the skill's id only, never its name, description or instructions.
//
// Sharing (0880_brand_skill_visibility.sql): a skill's text reaches other people only by a person's click on
// the Skills page, for the version they saw. A new skill is `private` ("Just me"): it loads only in its maker's chats.
// Route 87 shares it (`team`) or takes it back, at the rev the person saw. The agent (`saveSkill`) changes only its
// person's own private skill, never a team one, and has no admin override.
//
// Who may delete or share a skill: the person who made it, or an admin (read from `members` in the same statement, so
// a role change can't race the write). Once the maker's personal data is deleted, their private skills are gone
// (`memberStore.pseudonymise`) and a team skill's `created_by` is NULL: only an active admin can delete or share it.
// Saving needs a person: a routine's own run (`m_system`) is refused by the tool.
//
// Who reads what: a member the team's skills and their own; an admin every one, each with its owner and state; a
// run with no person (a routine's, `m_system`) the team's only. A skill the reader can't see answers
// as if it weren't there, and the "name taken" refusal says nothing of whose it is.
import {
  BRAND_PRIVATE_SKILLS_MAX, BRAND_SKILLS_BYTES_MAX, BRAND_SKILLS_RUN_MAX, BRAND_TEAM_SKILLS_MAX, BrandSkillFile, brandSkillBodyProblem, brandSkillBytes, brandSkillDescriptionProblem, brandSkillNameProblem, cleanBody,
} from '../../shared/protocol/brand-skills.ts'
import type { BrandSkillVisibility } from '../../shared/contract/skill.ts'
import { auditInsert } from '../db/audit.ts'
import type { AuditArgs } from '../../shared/contract/audit.ts'
import { SYSTEM_MEMBER_ID, writeStamp } from '../db/ids.ts'

export interface BrandSkillRow {
  id: string
  name: string
  description: string
  body: string
  created_by: string | null
  created_at_ms: number
  updated_by: string | null
  updated_at_ms: number
  rev: number
  req_id: string | null
  visibility: BrandSkillVisibility
}

/** A row with its maker's name (null when the member row has none, or was pseudonymised). */
export type BrandSkillListed = BrandSkillRow & { creator_name: string | null }

export interface At { actorId: string; requestId: string; nowMs: number }
export interface SkillInput { name: string; description: string; body: string }
/**
 * Whose skills a reader sees: `all` (an admin: every skill), or the team's plus `ownerId`'s own (null: the team's only,
 * as a run with no person).
 */
export type SkillReader = { all: true } | { all: false; ownerId: string | null }

export type SaveOutcome =
  | { ok: BrandSkillRow; created: boolean }
  | { refused: 'invalid'; why: string }
  // `shared`: the name is a team skill, which only a click on the Skills page changes. `name_taken`: another person's
  // private skill holds the name (said neutrally, so it reveals nothing of the skill).
  // `limit`: the person already has 10 private skills. `too_large`: the run's skills would pass 384 KiB.
  /** `mine`: the actor made the shared skill. */
  | { refused: 'shared'; mine: boolean }
  | { refused: 'inactive' | 'name_taken' | 'limit' | 'too_large' | 'conflict' }
export type DeleteOutcome = { ok: BrandSkillListed } | { conflict: BrandSkillRow } | { refused: 'not_found' | 'not_owner' }
// `no_owner`: taking a team skill whose maker's data is deleted back to Just me (it would load for nobody; delete it).
// `team_limit`: the team already shares 25. `private_limit`: taking it back would be the maker's 11th private skill.
// `run_limit`: sharing would put some person's run (team plus their private skills) over 35 skills, which the run's
// `LIMIT` would cut without a word (only a person who had more than 10 private skills before the caps can come near it).
// `too_large`: it would put some person's run over 384 KiB.
export type SharingOutcome = { ok: BrandSkillListed } | { conflict: BrandSkillRow } | { refused: 'not_found' | 'not_owner' | 'no_owner' | 'team_limit' | 'private_limit' | 'run_limit' | 'too_large' }

const base64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
/** `bs_` + 128 random bits (the audit contract's `BrandSkillIdSchema`). */
export const newBrandSkillId = (): string => `bs_${base64url(crypto.getRandomValues(new Uint8Array(16)))}`

/** The UTF-8 bytes a row counts against the budget, in SQL (the same sum as `brandSkillBytes`). */
const ROW_BYTES = 'length(CAST(name AS BLOB)) + length(CAST(description AS BLOB)) + length(CAST(body AS BLOB))'
/** Bytes of the team's skills: every run carries them. */
const TEAM_BYTES = `(SELECT COALESCE(SUM(${ROW_BYTES}), 0) FROM brand_skills WHERE visibility = 'team')`
/** Bytes of one person's private skills, but the one `id` (`?` `?`: the person, then the skill being written). */
const PRIVATE_BYTES_OF = `(SELECT COALESCE(SUM(${ROW_BYTES}), 0) FROM brand_skills WHERE visibility = 'private' AND created_by = ? AND id != ?)`
/**
 * The most bytes any one person's private skills hold, leaving out the skill being shared (`?`: its id): the worst run
 * the team's skills will be added to.
 */
const WORST_PRIVATE_BYTES = `(SELECT COALESCE(MAX(t), 0) FROM (SELECT SUM(${ROW_BYTES}) AS t FROM brand_skills WHERE visibility = 'private' AND id != ? GROUP BY created_by))`
/** The most private skills any one person has, leaving out the skill being shared (`?`: its id). */
const WORST_PRIVATE_COUNT = `(SELECT COALESCE(MAX(c), 0) FROM (SELECT count(*) AS c FROM brand_skills WHERE visibility = 'private' AND id != ? GROUP BY created_by))`
const ACTIVE_PERSON_ROW = "id = ? AND kind = 'person' AND status = 'active' AND pseudonymised_at_ms IS NULL"
const ACTIVE_PERSON = `EXISTS (SELECT 1 FROM members WHERE ${ACTIVE_PERSON_ROW})`
/** The maker or an admin, while still an active person. */
const MAY_CHANGE = `EXISTS (SELECT 1 FROM members WHERE ${ACTIVE_PERSON_ROW} AND (members.id = brand_skills.created_by OR role = 'admin'))`
const isActivePerson = (db: SkillDatabase, actorId: string) => db.prepare(`SELECT 1 WHERE ${ACTIVE_PERSON}`).bind(actorId).first()

export interface SkillQueryResult<T = unknown> {
  results: T[]
  meta: { changes: number }
}
export interface SkillStatement {
  bind(...values: unknown[]): SkillStatement
  first<T = Record<string, unknown>>(): Promise<T | null>
  all<T = Record<string, unknown>>(): Promise<SkillQueryResult<T>>
}
/** The portion of D1 used by the store, also supplied by the sandbox eval harness. */
export interface SkillDatabase {
  prepare(sql: string): SkillStatement
  batch(statements: SkillStatement[]): Promise<SkillQueryResult[]>
}

/** The input as kept (trimmed name and description, the body cleaned), or why it can't be. */
export function checkSkill(i: SkillInput): { ok: SkillInput } | { why: string } {
  const name = i.name.trim()
  const description = i.description.trim()
  const body = cleanBody(i.body)
  const why = brandSkillNameProblem(name) ?? brandSkillDescriptionProblem(description) ?? brandSkillBodyProblem(body)
  return why === null ? { ok: { name, description, body } } : { why }
}

const readByName = (db: SkillDatabase, name: string): Promise<BrandSkillRow | null> => db.prepare('SELECT * FROM brand_skills WHERE name = ?').bind(name).first<BrandSkillRow>()
const readById = (db: SkillDatabase, id: string): Promise<BrandSkillRow | null> => db.prepare('SELECT * FROM brand_skills WHERE id = ?').bind(id).first<BrandSkillRow>()

function auditStmt(db: SkillDatabase, at: At, args: AuditArgs, id: string, stamp: string): SkillStatement {
  const s = auditInsert({ atMs: at.nowMs, actorId: at.actorId, args, target: { kind: 'brand_skill', id }, requestId: at.requestId }, { table: 'brand_skills', where: 'id = ?', params: [id], stamp })
  return db.prepare(s.sql).bind(...s.params)
}

const written = <T extends BrandSkillRow = BrandSkillRow>(r: SkillQueryResult, what: string): T => {
  const row = (r.results as T[] | undefined)?.[0]
  if (!row) throw new Error(`${what}: the write returned no row`)
  return row
}

/** The rows `reader` sees, as a condition on `brand_skills s` and its parameters. */
const seenBy = (r: SkillReader): { where: string; params: (string | null)[] } =>
  r.all ? { where: '1', params: [] } : { where: "(s.visibility = 'team' OR s.created_by = ?)", params: [r.ownerId] }
const LISTED = 'SELECT s.*, CASE WHEN m.pseudonymised_at_ms IS NULL THEN m.name END AS creator_name FROM brand_skills s LEFT JOIN members m ON m.id = s.created_by'

/** The brand's skills `reader` sees, by name, each with its maker's name (null once cleared or pseudonymised). */
export async function listSkills(db: SkillDatabase, reader: SkillReader): Promise<BrandSkillListed[]> {
  const seen = seenBy(reader)
  // No limit (-1): what a reader sees is bounded by the caps (25 shared, 10 private each; an admin sees every person's).
  const res = await db.prepare(`${LISTED} WHERE ${seen.where} ORDER BY s.name LIMIT -1`).bind(...seen.params).all<BrandSkillListed>()
  return res.results
}

/** One skill by name, if `reader` sees it, with its maker's name (null once cleared or pseudonymised), or null. */
export const getSkill = (db: SkillDatabase, name: string, reader: SkillReader): Promise<BrandSkillListed | null> => {
  const seen = seenBy(reader)
  return db.prepare(`${LISTED} WHERE s.name = ? AND ${seen.where}`).bind(name, ...seen.params).first<BrandSkillListed>()
}

/**
 * What a run's start carries: each valid skill the run's person uses (the team's and their own private ones), by name.
 * A run with no person (`ownerId` is `m_system`: a routine's) carries the team's only, so a skill no person shared never
 * reaches it.
 */
export async function skillFiles(db: SkillDatabase, ownerId: string): Promise<BrandSkillFile[]> {
  const seen = seenBy({ all: false, ownerId: ownerId === SYSTEM_MEMBER_ID ? null : ownerId })
  const res = await db.prepare(`SELECT s.id, s.name, s.description, s.body FROM brand_skills s WHERE ${seen.where} ORDER BY s.name LIMIT ?`)
    .bind(...seen.params, BRAND_SKILLS_RUN_MAX).all<Pick<BrandSkillRow, 'id' | 'name' | 'description' | 'body'>>()
  const files: BrandSkillFile[] = []
  for (const { id, name, description, body } of res.results) {
    const file = BrandSkillFile.safeParse({ name, description, body })
    if (file.success) files.push(file.data)
    else console.warn({ event: 'brand_skill_invalid', skillId: id })
  }
  return files
}

/**
 * Saves a skill by name, as the agent does for the run's person: a new name makes a private one (if the brand has room);
 * the name of the actor's own private skill changes it. A team skill, or another person's, is refused: only route 87's
 * click changes what the team runs. No approval step (standing decision 6).
 */
export async function saveSkill(db: SkillDatabase, input: SkillInput, at: At, { createOnly = false } = {}): Promise<SaveOutcome> {
  const checked = checkSkill(input)
  if ('why' in checked) return { refused: 'invalid', why: checked.why }
  const s = checked.ok
  const bytes = brandSkillBytes(s)
  const before = await readByName(db, s.name)
  if (before && createOnly) return { refused: 'conflict' }
  const stamp = writeStamp(at.requestId)
  if (!before) {
    const id = newBrandSkillId()
    const [made] = await db.batch([
      db.prepare(
        `INSERT INTO brand_skills (id, name, description, body, created_by, created_at_ms, updated_by, updated_at_ms, rev, req_id, visibility)
          SELECT ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'private'
          WHERE NOT EXISTS (SELECT 1 FROM brand_skills WHERE name = ?)
            AND ${ACTIVE_PERSON}
            AND (SELECT count(*) FROM brand_skills WHERE visibility = 'private' AND created_by = ?) < ?
            AND ${TEAM_BYTES} + ${PRIVATE_BYTES_OF} + ? <= ? RETURNING *`,
      ).bind(id, s.name, s.description, s.body, at.actorId, at.nowMs, at.actorId, at.nowMs, stamp, s.name, at.actorId, at.actorId, BRAND_PRIVATE_SKILLS_MAX, at.actorId, id, bytes, BRAND_SKILLS_BYTES_MAX),
      auditStmt(db, at, { action: 'brand_skill.created', skillId: id }, id, stamp),
    ])
    if (made && made.meta.changes > 0) return { ok: written(made, 'saveSkill'), created: true }
    if (!(await isActivePerson(db, at.actorId))) return { refused: 'inactive' }
    // The same name raced this one in (the caller saves again to change it), or the person has 10 private skills.
    if (await readByName(db, s.name)) return { refused: 'conflict' }
    const { n } = (await db.prepare("SELECT count(*) AS n FROM brand_skills WHERE visibility = 'private' AND created_by = ?").bind(at.actorId).first<{ n: number }>())!
    return { refused: n >= BRAND_PRIVATE_SKILLS_MAX ? 'limit' : 'too_large' }
  }
  const owned = (r: BrandSkillRow) => r.created_by === at.actorId
  if (before.visibility === 'team') return { refused: 'shared', mine: owned(before) }
  if (!owned(before)) return { refused: 'name_taken' }
  // The rules again in the statement: still private, still the actor's, the actor still an active person.
  const [changed] = await db.batch([
    db.prepare(
      `UPDATE brand_skills SET description = ?, body = ?, updated_by = ?, updated_at_ms = ?, rev = rev + 1, req_id = ?
        WHERE id = ? AND rev = ? AND visibility = 'private' AND created_by = ? AND ${ACTIVE_PERSON}
          AND ${TEAM_BYTES} + ${PRIVATE_BYTES_OF} + ? <= ? RETURNING *`,
    ).bind(s.description, s.body, at.actorId, at.nowMs, stamp, before.id, before.rev, at.actorId, at.actorId, at.actorId, before.id, bytes, BRAND_SKILLS_BYTES_MAX),
    auditStmt(db, at, { action: 'brand_skill.changed', skillId: before.id }, before.id, stamp),
  ])
  if (changed && changed.meta.changes > 0) return { ok: written(changed, 'saveSkill'), created: false }
  // Refused: a departed actor first, then a change that came in meanwhile (a share bumps the rev), then size.
  if (!(await isActivePerson(db, at.actorId))) return { refused: 'inactive' }
  const now = await readById(db, before.id)
  if (!now || now.rev !== before.rev) return { refused: 'conflict' }
  if (now.visibility === 'team') return { refused: 'shared', mine: owned(now) }
  if (!owned(now)) return { refused: 'name_taken' }
  return { refused: 'too_large' }
}

/**
 * Why a delete or share the statement refused can't go ahead, for a row that's there: an actor who may not change it
 * is `not_owner`, or `not_found` when the skill is another person's private one (the actor can't see it).
 */
async function refusedFor(db: SkillDatabase, row: BrandSkillRow, actorId: string): Promise<'not_found' | 'not_owner' | null> {
  const may = await db.prepare(`SELECT 1 AS ok FROM brand_skills WHERE id = ? AND ${MAY_CHANGE}`).bind(row.id, actorId).first()
  if (may) return null
  return row.visibility === 'private' && row.created_by !== actorId ? 'not_found' : 'not_owner'
}

/**
 * Deletes a skill at the rev last read, if the actor made it or is an admin. Three statements in one batch: stamp the
 * row (every rule in its WHERE), write the line guarded on that stamp, then delete the stamped row.
 */
export async function deleteSkill(db: SkillDatabase, i: { id: string; ifRev: number }, at: At): Promise<DeleteOutcome> {
  const stamp = writeStamp(at.requestId)
  const [stamped] = await db.batch([
    db.prepare(
      `UPDATE brand_skills SET req_id = ? WHERE id = ? AND rev = ? AND ${MAY_CHANGE}
        RETURNING *, (SELECT name FROM members WHERE id = brand_skills.created_by AND pseudonymised_at_ms IS NULL) AS creator_name`,
    ).bind(stamp, i.id, i.ifRev, at.actorId),
    auditStmt(db, at, { action: 'brand_skill.deleted', skillId: i.id }, i.id, stamp),
    db.prepare('DELETE FROM brand_skills WHERE id = ? AND req_id = ?').bind(i.id, stamp),
  ])
  if (stamped && stamped.meta.changes > 0) return { ok: written<BrandSkillListed>(stamped, 'deleteSkill') }
  // Refused: an unknown id first, then who may delete it, then the row as it is now.
  const row = await readById(db, i.id)
  if (!row) return { refused: 'not_found' }
  const refused = await refusedFor(db, row, at.actorId)
  if (refused) return { refused }
  return { conflict: row }
}

/**
 * Route 87: shares a skill with the team (`team`) or takes it back (`private`, which is also how an admin turns a team
 * skill off), at the rev the person saw, if they made it or are an admin. One batch: the change (every rule in its
 * WHERE, the rev bumped so a later click binds to the new version), then its line guarded on the stamp. Asking for the
 * state it's already in at that rev changes nothing and writes no line. A team skill whose maker's data is deleted
 * (`created_by` NULL) stays team: as Just me it would load for nobody, so an admin deletes it instead.
 */
export async function setSkillVisibility(db: SkillDatabase, i: { id: string; visibility: BrandSkillVisibility; ifRev: number }, at: At): Promise<SharingOutcome> {
  const stamp = writeStamp(at.requestId)
  const [changed] = await db.batch([
    db.prepare(
      `UPDATE brand_skills SET visibility = ?, rev = rev + 1, req_id = ?
        WHERE id = ? AND rev = ? AND visibility <> ? AND (? = 'team' OR created_by IS NOT NULL) AND ${MAY_CHANGE}
          AND (? <> 'team' OR ((SELECT count(*) FROM brand_skills WHERE visibility = 'team') < ?
            AND (SELECT count(*) FROM brand_skills WHERE visibility = 'team') + 1 + ${WORST_PRIVATE_COUNT} <= ?
            AND ${TEAM_BYTES} + (${ROW_BYTES}) + ${WORST_PRIVATE_BYTES} <= ?))
          AND (? <> 'private' OR (SELECT count(*) FROM brand_skills b WHERE b.visibility = 'private' AND b.created_by = brand_skills.created_by) < ?)
        RETURNING *, (SELECT name FROM members WHERE id = brand_skills.created_by AND pseudonymised_at_ms IS NULL) AS creator_name`,
    ).bind(i.visibility, stamp, i.id, i.ifRev, i.visibility, i.visibility, at.actorId, i.visibility, BRAND_TEAM_SKILLS_MAX, i.id, BRAND_SKILLS_RUN_MAX, i.id, BRAND_SKILLS_BYTES_MAX, i.visibility, BRAND_PRIVATE_SKILLS_MAX),
    auditStmt(db, at, { action: i.visibility === 'team' ? 'brand_skill.shared' : 'brand_skill.unshared', skillId: i.id }, i.id, stamp),
  ])
  if (changed && changed.meta.changes > 0) return { ok: written<BrandSkillListed>(changed, 'setSkillVisibility') }
  // Refused: an unknown id first, then who may share it, then already so at that rev (nothing to do), then no maker to
  // take it back to, else a conflict.
  const row = await readById(db, i.id)
  if (!row) return { refused: 'not_found' }
  const refused = await refusedFor(db, row, at.actorId)
  if (refused) return { refused }
  if (row.rev === i.ifRev && row.visibility === i.visibility) {
    const same = await db.prepare(`${LISTED} WHERE s.id = ?`).bind(i.id).first<BrandSkillListed>()
    // The exact rev asked: a row another edit moved on between the two reads is a conflict, never an answer for this rev.
    if (same?.rev === i.ifRev) return { ok: same }
  }
  if (row.rev === i.ifRev && i.visibility === 'private' && row.created_by === null) return { refused: 'no_owner' }
  // At the rev the person saw and a real change, the caps are all that's left.
  if (row.rev === i.ifRev && row.visibility !== i.visibility) {
    if (i.visibility === 'private') return { refused: 'private_limit' }
    const { n } = (await db.prepare("SELECT count(*) AS n FROM brand_skills WHERE visibility = 'team'").first<{ n: number }>())!
    if (n >= BRAND_TEAM_SKILLS_MAX) return { refused: 'team_limit' }
    const { worst } = (await db.prepare(`SELECT ${WORST_PRIVATE_COUNT} AS worst`).bind(i.id).first<{ worst: number }>())!
    return { refused: n + 1 + worst > BRAND_SKILLS_RUN_MAX ? 'run_limit' : 'too_large' }
  }
  return { conflict: row }
}

/** The D1 stores' slot (server/db/stores.ts). */
export function brandSkillStore({ db }: { db: SkillDatabase }) {
  return {
    list: (reader: SkillReader) => listSkills(db, reader),
    get: (name: string, reader: SkillReader) => getSkill(db, name, reader),
    files: (ownerId: string) => skillFiles(db, ownerId),
    save: (i: SkillInput, at: At) => saveSkill(db, i, at),
    remove: (i: { id: string; ifRev: number }, at: At) => deleteSkill(db, i, at),
    share: (i: { id: string; visibility: BrandSkillVisibility; ifRev: number }, at: At) => setSkillVisibility(db, i, at),
  }
}
export type BrandSkillStore = ReturnType<typeof brandSkillStore>
