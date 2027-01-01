// Members: sign-in binding, invite and re-invite, role change, removal, the last-Admin rule,
// renaming (`g:name`) and pseudonymising. Every guard sits in the statement's WHERE (never a read, then a write); a
// read only picks a candidate or explains a statement that matched nothing. Each write is one batch with its audit line.
// An invite, re-invite, role change or removal also lands only while its caller is still an active Admin, read in the
// same statement: a demotion or removal that commits after the route let the request through stops it (`not_admin`).
import type { InviteInput, MemberRecord, MemberRole, MemberStatus } from '../../shared/contract/members.ts'
import type { Principal } from '../auth/principal.ts'
import type { SignIn, SignInRefusal } from '../auth/stores.ts'
import { auditInsert } from './audit.ts'
import type { AuditHook, Guard } from './audit.ts'
import { newMemberId, writeStamp } from './ids.ts'
import { photoUrl } from './photos.ts'
import { revokeMemberGrantsStmts } from '../permissions/grants.ts'
import { handedOverLines, REROUTE_TO_ADMINS_SQL } from '../permissions/members-approve.ts'
import { ADMINS_APPROVER } from '../outbox/card.ts'
import { withdrawForRemovedConnection } from '../outbox/connection-removed.ts'
import { BRAND_WRITER } from './settings.ts'
import { all, first, runBatch, stmt } from './sql.ts'
import type { Stmt } from './sql.ts'

/** Who writes, for which request, at the request's one clock. `actorId` is always a member id. */
export interface At {
  actorId: string
  requestId: string
  nowMs: number
}

export interface MemberRow {
  id: string
  /** A stored row may still carry the retired kind `inhouse` until its migration; no query here reads one as a person. */
  kind: 'person' | 'service'
  role: MemberRole | null
  status: MemberStatus
  name: string | null
  title: string | null
  email_norm: string | null
  subject: string | null
  service_name: 'smoke' | 'system' | null
  photo_key: string | null
  rev: number
  created_at_ms: number
  invited_by: string | null
  removed_at_ms: number | null
  pseudonymised_at_ms: number | null
  req_id: string | null
}

/** The name a pseudonymised member shows everywhere. */
export const FORMER_MEMBER = 'Former member'

/** A person's row as the API serves it. */
export function memberRecord(row: MemberRow): MemberRecord {
  if (row.kind !== 'person' || row.role === null) throw new Error('memberRecord: not a person row')
  return {
    id: row.id,
    name: row.name ?? FORMER_MEMBER,
    email: row.email_norm,
    title: row.title,
    role: row.role,
    status: row.status,
    photo: row.photo_key ? photoUrl(row.id, row.photo_key) : null,
    rev: row.rev,
  }
}

/** `{ ok }` applied, `{ conflict }` a stale ifRev (with the record as it is now), `{ refused }` a rule said no. */
export type Outcome<T, R extends string> = { ok: T } | { conflict: T } | { refused: R }

const OPEN = "status IN ('invited', 'active')"
/** At least one other active Admin: the last-Admin guard, evaluated inside the statement. */
const ANOTHER_ADMIN = "(SELECT COUNT(*) FROM members WHERE kind = 'person' AND role = 'admin' AND status = 'active' AND id <> ?) >= 1"
/** The caller (`at.actorId`) is an active Admin, evaluated inside the statement. */
const CALLER_ADMIN = `EXISTS (SELECT 1 FROM members bw WHERE bw.id = ? AND ${BRAND_WRITER})`

const memberGuard = (id: string, stamp: string): Guard => ({ table: 'members', where: 'id = ?', params: [id], stamp })
/** The member row this write stamped, as a condition for the lapses written with it. */
const changedBy = (id: string, stamp: string) => ({ sql: 'SELECT 1 FROM members WHERE id = ? AND req_id = ?', params: [id, stamp] })

/**
 * A demotion hands the demoted person's own waiting cards that only an Admin may approve (a
 * refund, a connected tool's write the mark "members can approve" doesn't cover) to the admins (`REROUTE_TO_ADMINS_SQL`, read after the role changed), each
 * with its `action.handed_over` line, in the demotion's batch and only where it applied. Without it, a card they asked as
 * an Admin (or under a mark since removed, while an Admin) would wait with an Approve nobody may give.
 */
function demotedCardsStmts(id: string, stamp: string, at: At): Stmt[] {
  const which = `state = 'waiting' AND asked_by = ? AND EXISTS (SELECT 1 FROM members WHERE id = ? AND req_id = ?)`
  return [
    handedOverLines(which, [id, id, stamp], { atMs: at.nowMs, actorId: at.actorId, requestId: at.requestId }),
    stmt(
      `UPDATE outbox_actions SET approver_kind = 'admins', approver = ?, rev = rev + 1, updated_at_ms = ?
       WHERE ${which} AND ${REROUTE_TO_ADMINS_SQL}`,
      ADMINS_APPROVER, at.nowMs, id, id, stamp,
    ),
  ]
}

// ---------- statement builders (pure: the seed renders them as SQL) ----------

/**
 * A new `invited` row and its `member.invited` line: inserted only while no open row has this email (the partial unique
 * index backs it up) and, for `by: 'admin'`, while the caller is an active Admin. `by: 'system'` is only for the first
 * Admin's invite (the release step's SQL, the seed and test fixtures), which no Admin is there to make. `title` missing
 * is NULL, never ''.
 */
export function newInviteStmts(input: InviteInput, at: At, by: 'admin' | 'system', id: string = newMemberId()): { id: string; stamp: string; stmts: Stmt[] } {
  const stamp = writeStamp(at.requestId)
  const email = input.email.trim().toLowerCase()
  const caller = by === 'admin' ? { sql: ` AND ${CALLER_ADMIN}`, params: [at.actorId] } : { sql: '', params: [] }
  return {
    id,
    stamp,
    stmts: [
      stmt(
        `INSERT INTO members (id, kind, role, status, name, title, email_norm, created_at_ms, invited_by, req_id)
         SELECT ?, 'person', ?, 'invited', ?, ?, ?, ?, ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM members WHERE kind = 'person' AND email_norm = ? AND ${OPEN})${caller.sql}`,
        id, input.role, input.name, input.title ?? null, email, at.nowMs, at.actorId, stamp, email, ...caller.params,
      ),
      auditInsert({ atMs: at.nowMs, actorId: at.actorId, args: { action: 'member.invited', memberId: id, role: input.role }, target: { kind: 'member', id }, requestId: at.requestId }, memberGuard(id, stamp)),
    ],
  }
}

function reinviteStmts(removedId: string, input: InviteInput, at: At): Stmt[] {
  const stamp = writeStamp(at.requestId)
  const email = input.email.trim().toLowerCase()
  return [
    stmt(
      `UPDATE members SET status = 'invited', role = ?, name = ?, title = ?, invited_by = ?, removed_at_ms = NULL, rev = rev + 1, req_id = ?
       WHERE id = ? AND kind = 'person' AND status = 'removed' AND email_norm = ? AND pseudonymised_at_ms IS NULL
         AND NOT EXISTS (SELECT 1 FROM members WHERE kind = 'person' AND email_norm = ? AND ${OPEN})
         AND ${CALLER_ADMIN}`,
      input.role, input.name, input.title ?? null, at.actorId, stamp, removedId, email, email, at.actorId,
    ),
    auditInsert({ atMs: at.nowMs, actorId: at.actorId, args: { action: 'member.reinvited', memberId: removedId, role: input.role }, target: { kind: 'member', id: removedId }, requestId: at.requestId }, memberGuard(removedId, stamp)),
    // A removed Admin re-invited as a member is a demotion too: their own waiting cards the
    // mark doesn't cover go to the admins, only where the re-invite applied.
    ...(input.role === 'member' ? demotedCardsStmts(removedId, stamp, at) : []),
  ]
}

// ---------- the store ----------

export interface MemberStoreDeps {
  db: D1Database
  hook?: AuditHook
}

type PersonPrincipal = Omit<Extract<Principal, { kind: 'person' }>, 'expMs'>

export function memberStore({ db, hook = s => s }: MemberStoreDeps) {
  /** The batch with every audit insert passed through the test hook (the identity outside tests). */
  const write = (stmts: Stmt[]) => runBatch(db, stmts.map(s => (s.sql.startsWith('INSERT INTO audit_log') ? hook(s) : s)))
  const row = (id: string) => first<MemberRow>(db, stmt('SELECT * FROM members WHERE id = ?', id))
  const person = async (id: string) => {
    const r = await row(id)
    return r && r.kind === 'person' ? r : null
  }
  const bySubject = (subject: string) => first<MemberRow>(db, stmt("SELECT * FROM members WHERE kind = 'person' AND subject = ?", subject))
  /** Explains a member write that matched nothing: its caller is no longer an active Admin (checked before any other rule). */
  const callerIsAdmin = async (at: At) => (await first<{ one: number }>(db, stmt(`SELECT 1 AS one WHERE ${CALLER_ADMIN}`, at.actorId))) !== null

  const personAnswer = (r: MemberRow, requestId: string): { ok: PersonPrincipal } | { refused: SignInRefusal } => {
    if (r.status === 'removed') return { refused: 'removed' }
    if (r.status !== 'active' || r.role === null || r.subject === null) return { refused: 'not_invited' }
    return { ok: { kind: 'person', memberId: r.id, role: r.role, subject: r.subject, requestId } }
  }

  /** Answers from the row bound to this subject, read once more (another request may have bound it first). */
  const answerBySubject = async (signIn: SignIn) => {
    const again = await bySubject(signIn.subject)
    return again ? personAnswer(again, signIn.requestId) : ({ refused: 'not_invited' } as const)
  }  /** A sign-in that just bound or restored its member row: as `answerBySubject`, marked `bound` (the Members list changed). */
  const boundAnswer = async (signIn: SignIn): Promise<{ ok: PersonPrincipal; bound: true } | { refused: SignInRefusal }> => {
    const a = await answerBySubject(signIn)
    return 'ok' in a ? { ...a, bound: true } : a
  }


  return {
    // ---------- MemberDirectory ----------

    async resolvePerson(signIn: SignIn): Promise<{ ok: PersonPrincipal; bound?: true } | { refused: SignInRefusal }> {
      const at: At = { actorId: '', requestId: signIn.requestId, nowMs: signIn.nowMs }
      // 1. A person row with this subject.
      const bound = await bySubject(signIn.subject)
      if (bound) {
        if (bound.status !== 'invited') return personAnswer(bound, signIn.requestId)
        // Re-invited after removal, the same identity signing in again: restore it.
        const stamp = writeStamp(at.requestId)
        await write([
          stmt("UPDATE members SET status = 'active', rev = rev + 1, req_id = ? WHERE id = ? AND kind = 'person' AND status = 'invited' AND subject = ?", stamp, bound.id, signIn.subject),
          auditInsert({ atMs: at.nowMs, actorId: bound.id, args: { action: 'member.restored', memberId: bound.id }, target: { kind: 'member', id: bound.id }, requestId: at.requestId }, memberGuard(bound.id, stamp)),
        ])
        return boundAnswer(signIn)
      }
      const invite = await first<MemberRow>(db, stmt("SELECT * FROM members WHERE kind = 'person' AND status = 'invited' AND email_norm = ?", signIn.email))
      if (!invite) return { refused: 'not_invited' }
      if (invite.subject === null) {
        // 2. Bind the open invite to this subject, once.
        const stamp = writeStamp(at.requestId)
        await write([
          stmt("UPDATE members SET subject = ?, status = 'active', rev = rev + 1, req_id = ? WHERE id = ? AND kind = 'person' AND status = 'invited' AND subject IS NULL", signIn.subject, stamp, invite.id),
          auditInsert({ atMs: at.nowMs, actorId: invite.id, args: { action: 'member.bound', memberId: invite.id }, target: { kind: 'member', id: invite.id }, requestId: at.requestId }, memberGuard(invite.id, stamp)),
        ])
        return boundAnswer(signIn)
      }
      // 3. A re-invite of a removed member, signed in as a new identity: a new member row; the old id stays removed.
      const newId = newMemberId()
      const oldStamp = writeStamp(at.requestId)
      const newStamp = writeStamp(at.requestId)
      await write([
        stmt(
          "UPDATE members SET status = 'removed', removed_at_ms = ?, rev = rev + 1, req_id = ? WHERE id = ? AND kind = 'person' AND status = 'invited' AND subject = ?",
          at.nowMs, oldStamp, invite.id, invite.subject,
        ),
        stmt(
          `INSERT INTO members (id, kind, role, status, name, title, email_norm, subject, created_at_ms, invited_by, req_id)
           SELECT ?, 'person', role, 'active', name, title, email_norm, ?, ?, invited_by, ?
           FROM members WHERE id = ? AND status = 'removed' AND req_id = ?`,
          newId, signIn.subject, at.nowMs, newStamp, invite.id, oldStamp,
        ),
        auditInsert({ atMs: at.nowMs, actorId: newId, args: { action: 'member.bound', memberId: newId, replaces: invite.id }, target: { kind: 'member', id: newId }, requestId: at.requestId }, memberGuard(newId, newStamp)),
      ])
      return boundAnswer(signIn)
    },

    async serviceMember(name: 'smoke'): Promise<string> {
      const r = await first<{ id: string }>(db, stmt("SELECT id FROM members WHERE kind = 'service' AND service_name = ? AND status = 'active'", name))
      if (!r) throw new Error(`no ${name} service row`)
      return r.id
    },

    async profile(memberId: string): Promise<{ name: string; email: string | null; photoKey: string | null } | null> {
      const r = await row(memberId)
      if (!r) return null
      return { name: r.name ?? FORMER_MEMBER, email: r.email_norm, photoKey: r.photo_key }
    },

    // ---------- the members routes ----------

    /**
     * One page of every person row (invited, active and removed, each with its status; a pseudonymised one under its
     * pseudonym), by id: history names removed people too. The Members page shows the open ones.
     */
    async list(page: { limit: number; afterId: string | null }): Promise<{ items: MemberRecord[]; lastId: string | null }> {
      const rows = await all<MemberRow>(db, stmt(
        `SELECT * FROM members WHERE kind = 'person' AND id > ? ORDER BY id LIMIT ?`, page.afterId ?? '', page.limit + 1,
      ))
      const more = rows.length > page.limit
      const items = rows.slice(0, page.limit).map(memberRecord)
      return { items, lastId: more ? items[items.length - 1].id : null }
    },

    async get(id: string): Promise<MemberRecord | null> {
      const r = await person(id)
      return r && memberRecord(r)
    },

    /** Which of `ids` may hold no connection of their own (removed people and Members), in one read. */
    async notAdminsAmong(ids: readonly string[]): Promise<string[]> {
      if (ids.length === 0) return []
      const rows = await all<{ id: string }>(db, stmt(
        `SELECT id FROM members WHERE kind = 'person' AND (status = 'removed' OR role = 'member') AND id IN (${ids.map(() => '?').join(', ')})`, ...ids,
      ))
      return rows.map(r => r.id)
    },

    /**
     * Read before each removal of a run that takes `ownerId`'s own connections: either person's role can change while the
     * run goes. `owner`: they may hold connections again. `actor`: whoever removes is no longer an Admin, and isn't the
     * owner taking their own (an Admin who demotes themselves finishes it).
     */
    async removalStop(actorId: string, ownerId: string): Promise<'owner' | 'actor' | null> {
      const r = await first<{ owner_out: number; actor_admin: number }>(db, stmt(
        `SELECT EXISTS (SELECT 1 FROM members WHERE id = ? AND kind = 'person' AND (status = 'removed' OR role = 'member')) AS owner_out,
                EXISTS (SELECT 1 FROM members bw WHERE bw.id = ? AND ${BRAND_WRITER}) AS actor_admin`,
        ownerId, actorId,
      ))
      if (!r!.owner_out) return 'owner'
      return r!.actor_admin || actorId === ownerId ? null : 'actor'
    },

    /**
     * The personal connections whose removal the copy never saw finish, of people who may hold none (removed, or a Member):
     * every row but a `removed` one. `absent` counts: a remove that stopped after the hub's tombstone leaves the hub's
     * list, so the sync marks the row absent, with no history line and its cards and grants still there.
     */
    unfinishedRemovals(): Promise<{ account_id: string; owner: string }[]> {
      return all<{ account_id: string; owner: string }>(db, stmt(
        `SELECT t.account_id, t.owner FROM tool_connections t JOIN members m ON m.id = t.owner
         WHERE t.owner_known = 1 AND t.removed IS NOT 'removed' AND m.kind = 'person' AND (m.status = 'removed' OR m.role = 'member') ORDER BY t.account_id`,
      ))
    },

    /** Invite: 409 `already_member` while an open row has the email; else re-invite the latest removed row, or a new one. */
    async invite(input: InviteInput, at: At): Promise<{ ok: MemberRecord; reinvited: boolean } | { refused: 'already_member' | 'not_admin' }> {
      const email = input.email.trim().toLowerCase()
      const removed = await first<{ id: string }>(db, stmt(
        "SELECT id FROM members WHERE kind = 'person' AND status = 'removed' AND email_norm = ? AND pseudonymised_at_ms IS NULL ORDER BY removed_at_ms DESC, id DESC LIMIT 1",
        email,
      ))
      let id: string
      let results: D1Result[]
      if (removed) {
        id = removed.id
        results = await write(reinviteStmts(id, input, at))
      } else {
        const built = newInviteStmts(input, at, 'admin')
        id = built.id
        try {
          results = await write(built.stmts)
        } catch (err) {
          // The partial unique index: a concurrent invite for the same email won the insert.
          if (err instanceof Error && err.cause instanceof Error && /UNIQUE constraint failed/.test(err.cause.message)) return { refused: 'already_member' }
          throw err
        }
      }
      if (results[0].meta.changes === 0) return { refused: (await callerIsAdmin(at)) ? 'already_member' : 'not_admin' }
      const r = await person(id)
      if (!r) throw new Error('invite: no row after the write')
      return { ok: memberRecord(r), reinvited: removed !== null }
    },

    /**
     * A role change. Demoting needs another active Admin, checked in the statement. `withdrawn`: the cards a demotion
     * ended, those on the person's own connections. They end in this batch, before the rest are handed to the admins, so
     * none of them is handed to someone else, even while the hub can't remove the connection. The copy says whose a connection is; read here it can only end a card, never let one out, and a
     * connection it doesn't know yet loses its cards when the hub removes it.
     */
    async changeRole(input: { id: string; role: MemberRole; ifRev: number }, at: At): Promise<{ ok: MemberRecord; withdrawn: string[] } | Exclude<Outcome<MemberRecord, 'not_found' | 'last_admin' | 'unchanged' | 'not_admin'>, { ok: MemberRecord }>> {
      const from: MemberRole = input.role === 'admin' ? 'member' : 'admin'
      const stamp = writeStamp(at.requestId)
      const own = input.role === 'admin' ? [] : await all<{ account_id: string }>(db, stmt(
        'SELECT account_id FROM tool_connections WHERE owner = ? AND owner_known = 1 AND removed IS NULL', input.id,
      ))
      const ended = own.map(o => withdrawForRemovedConnection(o.account_id, at, changedBy(input.id, stamp)))
      const results = await write([
        stmt(
          `UPDATE members SET role = ?, rev = rev + 1, req_id = ?
           WHERE id = ? AND rev = ? AND kind = 'person' AND ${OPEN} AND role = ?
             AND (? = 'admin' OR status <> 'active' OR ${ANOTHER_ADMIN})
             AND ${CALLER_ADMIN}`,
          input.role, stamp, input.id, input.ifRev, from, input.role, input.id, at.actorId,
        ),
        auditInsert({ atMs: at.nowMs, actorId: at.actorId, args: { action: 'member.role_changed', memberId: input.id, from, to: input.role }, target: { kind: 'member', id: input.id }, requestId: at.requestId }, memberGuard(input.id, stamp)),
        // Lowering a role ends the member's own "Always allow" grants, in this batch, only where the
        // change applied.
        ...(input.role === 'member' ? revokeMemberGrantsStmts(input.id, 'role_lowered', at, changedBy(input.id, stamp)) : []),
        ...ended.flatMap(e => e.stmts),
        ...(input.role === 'member' ? demotedCardsStmts(input.id, stamp, at) : []),
        stmt(
          `SELECT DISTINCT COALESCE(group_id, id) AS id FROM outbox_actions WHERE state = 'withdrawn' AND stamp IN (${ended.map(() => '?').join(', ')}) ORDER BY 1`,
          ...ended.map(e => e.stamp),
        ),
      ])
      const r = await person(input.id)
      if (results[0].meta.changes > 0 && r) return { ok: memberRecord(r), withdrawn: (results.at(-1)!.results as { id: string }[]).map(w => w.id) }
      if (!(await callerIsAdmin(at))) return { refused: 'not_admin' }
      if (!r || r.status === 'removed') return { refused: 'not_found' }
      if (r.rev !== input.ifRev) return { conflict: memberRecord(r) }
      if (r.role === input.role) return { refused: 'unchanged' }
      return { refused: 'last_admin' }
    },

    /** Removal: never the last active Admin, checked in the statement. */
    async remove(input: { id: string; ifRev: number }, at: At): Promise<Outcome<MemberRecord, 'not_found' | 'last_admin' | 'not_admin'>> {
      const stamp = writeStamp(at.requestId)
      const [change] = await write([
        stmt(
          `UPDATE members SET status = 'removed', removed_at_ms = ?, rev = rev + 1, req_id = ?
           WHERE id = ? AND rev = ? AND kind = 'person' AND ${OPEN}
             AND (role <> 'admin' OR status <> 'active' OR ${ANOTHER_ADMIN})
             AND ${CALLER_ADMIN}`,
          at.nowMs, stamp, input.id, input.ifRev, input.id, at.actorId,
        ),
        auditInsert({ atMs: at.nowMs, actorId: at.actorId, args: { action: 'member.removed', memberId: input.id }, target: { kind: 'member', id: input.id }, requestId: at.requestId }, memberGuard(input.id, stamp)),
        // A removed member's grants end with the removal. A re-invite keeps the id, never the grants.
        ...revokeMemberGrantsStmts(input.id, 'member_removed', at, changedBy(input.id, stamp)),
        // Nor their Slack account: back on the team, they link it again themselves.
        stmt(`DELETE FROM slack_links WHERE member_id = ? AND EXISTS (${changedBy(input.id, stamp).sql})`, input.id, ...changedBy(input.id, stamp).params),
      ])
      const r = await person(input.id)
      if (change.meta.changes > 0 && r) return { ok: memberRecord(r) }
      if (!(await callerIsAdmin(at))) return { refused: 'not_admin' }
      if (!r || r.status === 'removed') return { refused: 'not_found' }
      if (r.rev !== input.ifRev) return { conflict: memberRecord(r) }
      return { refused: 'last_admin' }
    },

    /** `g:name`: the display name on the member's own row. `audit` is the line's arguments (the name redacted). */
    async rename(input: { id: string; name: string; ifRev: number; audit: { len: number; hash: string } }, at: At): Promise<Outcome<MemberRow, 'not_found'>> {
      const stamp = writeStamp(at.requestId)
      const [change] = await write([
        stmt(
          "UPDATE members SET name = ?, rev = rev + 1, req_id = ? WHERE id = ? AND rev = ? AND kind = 'person' AND pseudonymised_at_ms IS NULL AND status <> 'removed'",
          input.name, stamp, input.id, input.ifRev,
        ),
        auditInsert({ atMs: at.nowMs, actorId: at.actorId, args: { action: 'setting.changed', scope: 'personal', key: 'g:name', redacted: input.audit }, target: { kind: 'setting', id: 'g:name' }, requestId: at.requestId }, memberGuard(input.id, stamp)),
      ])
      const r = await person(input.id)
      if (change.meta.changes > 0 && r) return { ok: r }
      if (!r || r.status === 'removed' || r.pseudonymised_at_ms !== null) return { refused: 'not_found' }
      return { conflict: r }
    },

    /** The member row behind a person's personal settings (its name is `g:name`). */
    row,

    /**
     * Person deletion (no route yet): the row keeps its id and becomes "Former member"; title, email,
     * photo key and Access subject go (the identity can be invited again as someone new); the audit log is untouched.
     * The person's private brand skills ("Just me") go: they were theirs alone. Team skills
     * keep running with their `created_by` and `updated_by` links cleared to NULL so no person id stays on the skill.
     * Never the last active Admin. Writes no audit line.
     */
    async pseudonymise(id: string, at: At): Promise<{ ok: MemberRecord } | { refused: 'not_found' | 'last_admin' }> {
      const stamp = writeStamp(at.requestId)
      const [change] = await runBatch(db, [
        stmt(
          `UPDATE members SET name = ?, title = NULL, email_norm = NULL, photo_key = NULL, subject = NULL, status = 'removed',
             removed_at_ms = COALESCE(removed_at_ms, ?), pseudonymised_at_ms = ?, rev = rev + 1, req_id = ?
           WHERE id = ? AND kind = 'person' AND pseudonymised_at_ms IS NULL
             AND (role <> 'admin' OR status <> 'active' OR ${ANOTHER_ADMIN})`,
          FORMER_MEMBER, at.nowMs, at.nowMs, stamp, id, id,
        ),
        stmt(
          `DELETE FROM brand_skills WHERE created_by = ? AND visibility = 'private'
             AND EXISTS (SELECT 1 FROM members WHERE id = ? AND req_id = ?)`,
          id, id, stamp,
        ),
        stmt(
          `UPDATE brand_skills
           SET created_by = CASE WHEN created_by = ? THEN NULL ELSE created_by END,
               updated_by = CASE WHEN updated_by = ? THEN NULL ELSE updated_by END
           WHERE (created_by = ? OR updated_by = ?)
             AND EXISTS (SELECT 1 FROM members WHERE id = ? AND req_id = ?)`,
          id, id, id, id, id, stamp,
        ),
      ])
      const r = await person(id)
      if (!r) return { refused: 'not_found' }
      if (change.meta.changes > 0) return { ok: memberRecord(r) }
      return r.pseudonymised_at_ms !== null ? { refused: 'not_found' } : { refused: 'last_admin' }
    },
  }
}

export type MemberStore = ReturnType<typeof memberStore>
