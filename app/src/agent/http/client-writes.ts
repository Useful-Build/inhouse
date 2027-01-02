// HttpAgent, part 2 of 3: the writes (settings, photo, the team, memory, actions, files).
import { isSupportedTimeZone } from '../../lib/format'
import { NOT_FOUND, REASON } from '../../../shared/contract/error-codes'
import { meetsRule, settingRow } from '../../../shared/contract/settings-table'
import { holdReload } from '../../release'
import { AgentError } from '../types'
import type { AgentClient, CheckRulesClient, ConnectionsClient, SlackClient, AnswerCovers, AgentErrorCode, ErrorReason, LibraryFile, MemberRecord, MemoryLine, ProposalStanding, WaitingMemory, RoutineDef } from '../types'
import { libraryDownloadPath, libraryPreviewPath, uploadLibraryFile } from './library'
import { findMemoryLine, forgetMemoryLine, readProposal, readWaitingMemory, reviewLanded, reviewMemoryLine } from './memory'
import { setRoutineToggle } from './routines'
import { checkDataExport, dataExportUrl as dataExportPath } from './data-access'
import type { AvailableChannels, NotifyChannelList, PutNotifyChannels } from '../../../shared/contract/notify-slack'
import type { ActionCard, ActionChoice, ActionFilter, ActionItemsPage, ActionResolution } from '../../../shared/contract/actions'
import type { Permission } from '../../../shared/contract/permissions'
import type { CeilingList, CeilingRow, UpdateCeilingInput } from '../../../shared/contract/ceiling'
import type { ToolList } from '../../../shared/contract/tools'
import type { Question } from '../../../shared/contract/questions'
import type { QuestionReply } from '../../../shared/question-answers'
import type { Job } from '../../../shared/contract/jobs'
import { MESSAGE } from './transport'
import type { Contract } from './transport'
import { BRAND_LOGO, guard, decode, replaceById, UNAVAILABLE, rejected, byNewest } from './client-shared'
import type { Slices, SettingValue } from './client-shared'
import { HttpAgentReads } from './client-reads'
import { HttpAgentBase as HttpAgent } from './client-shared'

/** A write that loads its own code first: held from the press, as until that code is here nothing else knows of the write. */
export async function held<T>(run: () => Promise<T>): Promise<T> {
  const releaseReload = holdReload()
  try { return await run() } finally { releaseReload() }
}

const NOT_A_PICTURE = 'Use a PNG, JPEG or WebP picture.'
/** A picture's bytes and type from its data URL, or null when it isn't one the server takes. */
function pictureOf(dataUrl: string): { data: Uint8Array; type: string } | null {
  const m = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]*={0,2})$/.exec(dataUrl)
  const data = m && m[2].length > 0 && m[2].length % 4 === 0 ? decode(m[2]) : null
  return m && data ? { data, type: m[1] } : null
}

export class HttpAgentWrites extends HttpAgentReads {

  // ---------- writes ----------

  /** A write that never reached the server (the client's own check refused it): nothing changed, the person is told. */
  protected refuseLocal<T = void>(code: AgentErrorCode, text: string, reason?: ErrorReason, quiet = false): Promise<T> {
    return guard(Promise.reject<T>(this.fail(new AgentError(code, text, reason ? { reason } : {}), quiet)))
  }

  /**
   * A write that needs the schemas: it runs at once when they are here (so its change shows in the same turn), and after
   * they arrive when it was called before (a write made before the first reads are in).
   */
  protected needs<A extends unknown[]>(run: (k: Contract, ...a: A) => Promise<void>): (...a: A) => Promise<void> {
    return (...a) => {
      if (this.k) return run(this.k, ...a)
      // Until the schemas are here this write is in the page alone, so the tab must not reload itself.
      const releaseReload = holdReload()
      return guard(this.http.contract().then(k => run(k, ...a), (e: unknown) => {
        // The schemas chunk couldn't load (offline, a stale deploy): a fault of the client, told once, nothing sent.
        console.error('Inhouse: the schemas chunk did not load.', e)
        throw this.fail(new AgentError('unavailable', MESSAGE.unavailable))
      }).finally(releaseReload))
    }
  }

  protected write<T>(o: {
    lane?: string
    field?: string
    apply: (s: Slices) => Slices
    send: () => Promise<T>
    done: (s: Slices, answer: T, others: boolean) => Slices
    undo: (now: Slices, before: Slices, others: boolean) => Slices
    onConflict?: (s: Slices, current: Record<string, unknown> | null, others: boolean) => Slices
    after?: () => Promise<void>
    /** The caller tells the person about a refusal itself. */
    quiet?: boolean
  }): Promise<void> {
    const before = this.s
    this.commit(o.apply(before))
    const mine = this.s
    const lane = o.lane
    const field = o.field ?? lane
    const prior = lane ? this.lanes.get(lane) : undefined
    if (field) this.depth.set(field, (this.depth.get(field) ?? 0) + 1)
    let counted = field !== undefined
    const settle = () => {
      if (!counted || !field) return
      counted = false
      const n = (this.depth.get(field) ?? 1) - 1
      if (n > 0) this.depth.set(field, n); else this.depth.delete(field)
    }
    const others = () => field !== undefined && (this.depth.get(field) ?? 0) > 1
    const guarded = HttpAgent.guardedList(lane) ?? HttpAgent.guardedList(field)
    const w = guarded ? this.listWrites[guarded] : null
    let finished = () => {}
    let sending = () => {}
    if (w) {
      const settled: Promise<void> = new Promise(resolve => { finished = () => { if (w.queued.delete(settled)) { w.inFlight.delete(settled); w.done++; resolve() } } })
      sending = () => { if (w.queued.has(settled)) w.inFlight.add(settled) }
      w.queued.add(settled)
    }
    // Held from here, not from the request: a write waiting for `prior`, or for the read after that one, is in this page alone.
    const releaseReload = holdReload()
    const run = (async () => {
      await prior
      sending()
      try {
        const answer = await o.send()
        this.commit(o.done(this.s, answer, others()))
        finished()
        // Its answer is in, so what `after` reads (or any read meanwhile) is newer than what it showed.
        settle()
        await o.after?.()
      } catch (e) {
        finished()
        const err = e instanceof AgentError ? e : new AgentError('unknown', MESSAGE.unknown)
        const undone = !prior && this.s === mine ? before : o.undo(this.s, before, others())
        // Queued behind another write, it found that one's change on screen, not what the server has: the list is read again.
        if (prior && w) w.dirty = true
        this.commit(err.current !== undefined && o.onConflict ? o.onConflict(undone, err.current, others()) : undone)
        throw this.fail(err, o.quiet)
      } finally {
        finished()
        // A read of this list was given up on (or taken as it came) while writes were on their way: the last one reads it
        // again, without holding up this write.
        if (guarded && w?.dirty && w.queued.size === 0) { w.dirty = false; void this.refreshList(guarded, true) }
        settle()
        releaseReload()
      }
    })()
    if (lane) {
      const tail = run.then(() => undefined, () => undefined)
      this.lanes.set(lane, tail)
      void tail.then(() => { if (this.lanes.get(lane) === tail) this.lanes.delete(lane) })
    }
    return guard(run)
  }

  // ----- settings -----

  private withValue(s: Slices, key: string, value: SettingValue): Slices {
    const settings = { ...s.state.settings }
    const toggles = { ...s.state.toggles }
    delete settings[key]; delete toggles[key]
    if (typeof value === 'string') settings[key] = value
    else if (typeof value === 'boolean') toggles[key] = value
    return { ...s, state: { ...s.state, settings, toggles } }
  }
  private valueOf(s: Slices, key: string): SettingValue { return s.state.settings[key] ?? s.state.toggles[key] ?? null }

  private putSetting(k: Contract, key: string, raw: SettingValue, kind: 'text' | 'switch'): Promise<void> {
    const row = settingRow(key)
    // `r:` is a routine's switch (route 53), on or off and nothing else.
    if (kind === 'switch' && /^r:./.test(key) && !row && typeof raw === 'boolean') return this.putRoutineEnabled(k, key.slice(2), raw)
    if (kind === 'switch' && /^r:./.test(key) && !row) return this.refuse()
    if (!row) return this.refuseLocal('invalid', `"${key}" isn't a setting.`, REASON.wrongScope)
    if (raw !== null && (!meetsRule(row.rule, raw) || (row.rule.t === 'timezone' && (typeof raw !== 'string' || !isSupportedTimeZone(raw))))) return this.refuseLocal('invalid', `That isn't a value for "${key}".`, REASON.badType)
    // Text is kept as the server keeps it: trimmed.
    const value = typeof raw === 'string' && row.rule.t === 'text' ? raw.trim() : raw
    if (!k.BODIES.settingWrite.safeParse({ value, ifRev: 0 }).success) return this.refuseLocal('invalid', `That isn't a value for "${key}".`, REASON.badType)
    const record = `setting:${key}`
    // The name is on the member's row, so it shares that row's queue (and its rev) with the photo and the role.
    const meId = this.s.me?.memberId
    const lane = key === 'g:name' && meId ? `member:${meId}` : record
    const put = (s: Slices, rec: { value: SettingValue; rev: number }, others: boolean): Slices => {
      this.confirmed.set(record, rec.value)
      let next: Slices = { ...s, revs: { ...s.revs, [key]: rec.rev } }
      // A later write to this key is on screen: its value stays, and this answer only moves the rev it will send.
      if (!others) next = this.withValue(next, key, rec.value)
      return key === 'g:name' && meId ? this.bumpRev(next, meId, rec.rev) : next
    }
    return this.write({
      lane,
      field: record,
      apply: s => this.withValue(s, key, value),
      send: () => {
        // Read when it is sent: after the write before it in the queue has answered. The name's rev is the member row's latest known one.
        const ifRev = key === 'g:name' && meId ? this.revOfRow(meId) : this.s.revs[key] ?? 0
        return this.http.call({ method: 'PUT', path: `/api/settings/${row.scope}/${encodeURIComponent(key)}`, schema: 'setting', json: k.BODIES.settingWrite.parse({ value, ifRev }) })
      },
      done: (s, rec, others) => (others || this.valueOf(s, key) === value ? put(s, rec, others) : { ...s, revs: { ...s.revs, [key]: rec.rev } }),
      undo: (s, _before, others) => (others || this.valueOf(s, key) !== value ? s : this.withValue(s, key, (this.confirmed.get(record) ?? null) as SettingValue)),
      onConflict: (s, current, others) => {
        const rec = k.ANSWERS.setting.safeParse(current)
        return rec.success ? put(s, rec.data, others) : s
      },
      // The name is on the member's record too: its rev and the account menu's name moved.
      after: key === 'g:name' ? async () => { await Promise.all([this.refreshMembers(), this.refreshMe()]) }
        : key === 's:cap' || key === 's:alert' ? () => this.loadUsage(true)
          // A mode's switch, effort or model changes what route 38 lists.
          : /^tm:[^:]+:(on|effort|model)$/.test(key) ? () => this.refreshModels() : undefined,
    })
  }
  setToggle = this.needs((k, key: string, on: boolean) => this.putSetting(k, key, on, 'switch'))
  setSetting = this.needs((k, key: string, value: string | null) => this.putSetting(k, key, value, 'text'))

  // ----- photo -----

  setPhoto = this.needs((_k, memberId: string, dataUrl: string | null): Promise<void> => {
    const me = this.s.me
    if (!me || memberId !== me.memberId) {
      return this.s.members.some(m => m.id === memberId && m.status !== 'removed')
        ? this.refuseLocal('forbidden', 'You can only change your own photo.')
        : this.refuseLocal(NOT_FOUND, MESSAGE[NOT_FOUND])
    }
    let bytes: { data: Uint8Array; type: string } | undefined
    if (dataUrl !== null) {
      const picture = pictureOf(dataUrl)
      if (!picture) return this.refuseLocal('invalid', NOT_A_PICTURE, REASON.badType)
      bytes = picture
    }
    const photoAs = (s: Slices, photo: string | null): Slices => ({
      ...s, me: s.me && { ...s.me, photoUrl: photo }, members: s.members.map(x => (x.id === memberId ? { ...x, photo } : x)),
    })
    // What the server last said of this photo: there since `me` arrived (`takeMe`), so a refusal never reads the screen.
    const record = `photo:${memberId}`
    return this.write({
      lane: `member:${memberId}`,
      field: `member:${memberId}:photo`,
      apply: s => photoAs(s, dataUrl),
      send: () => this.http.call({ method: bytes ? 'PUT' : 'DELETE', path: '/api/photo', schema: 'photo', ...(bytes ? { bytes } : {}) }),
      // The answer carries the row's new rev: the next write to the row (the name, the role) is written at it.
      done: (s, r, others) => { this.confirmed.set(record, r.photoUrl); this.confirmRowPhoto(memberId, r.photoUrl, r.rev); return this.bumpRev(others ? s : photoAs(s, r.photoUrl), memberId, r.rev) },
      undo: (s, _before, others) => (others ? s : photoAs(s, this.confirmed.get(record) as string | null)),
      onConflict: (s, current, others) => {
        if (current === null) return s
        const photo = typeof current.photoUrl === 'string' ? current.photoUrl : null
        this.confirmed.set(record, photo)
        if (typeof current.rev === 'number') this.confirmRowPhoto(memberId, photo, current.rev)
        const next = others ? s : photoAs(s, photo)
        return typeof current.rev === 'number' ? this.bumpRev(next, memberId, current.rev) : next
      },
      after: () => this.refreshMembers(),
    })
  })
  setBrandLogo = this.needs((k, dataUrl: string | null): Promise<void> => {
    const bytes = dataUrl === null ? undefined : pictureOf(dataUrl)
    if (bytes === null) return this.refuseLocal('invalid', NOT_A_PICTURE, REASON.badType)
    const said = (s: Slices, logoUrl: string | null, others: boolean): Slices => {
      this.confirmed.set(BRAND_LOGO, logoUrl)
      return others ? s : { ...s, logoUrl }
    }
    return this.write({
      lane: BRAND_LOGO,
      apply: s => ({ ...s, logoUrl: dataUrl }),
      send: () => this.http.call({ method: bytes ? 'PUT' : 'DELETE', path: '/api/brand/logo', schema: 'brandLogo', ...(bytes ? { bytes } : {}) }),
      done: (s, r, others) => said(s, r.logoUrl, others),
      undo: (s, _before, others) => (others ? s : { ...s, logoUrl: this.confirmed.get(BRAND_LOGO) as string | null }),
      onConflict: (s, current, others) => {
        const now = k.ANSWERS.brandLogo.safeParse(current)
        return now.success ? said(s, now.data.logoUrl, others) : s
      },
    })
  })
  /** The photo of a member's confirmed row (a photo answer says what the server now holds, before any team read does). */
  private confirmRowPhoto = (id: string, photo: string | null, rev: number) => {
    const c = this.confirmed.get(`member:${id}`) as MemberRecord | undefined
    if (c && rev >= c.rev) this.confirmed.set(`member:${id}`, { ...c, photo })
  }
  /** A member's rev only ever goes up: a later answer (the photo's refresh, a name save) may already have moved it. */
  private bumpRev = (s: Slices, id: string, rev: number): Slices => {
    const c = this.confirmed.get(`member:${id}`) as MemberRecord | undefined
    if (c && c.rev < rev) this.confirmed.set(`member:${id}`, { ...c, rev })
    // A person whose own row isn't in the team as read (that read failed or was refused) still has a rev to write at: the name's.
    const revs = id === s.me?.memberId && (s.revs['g:name'] ?? 0) < rev ? { ...s.revs, 'g:name': rev } : s.revs
    return { ...s, revs, members: s.members.map(m => (m.id === id && m.rev < rev ? { ...m, rev } : m)) }
  }
  /** The latest rev known for a member's row: the list's, or (the signed-in person's own row not being in it) what their saves left. */
  private revOfRow = (id: string): number => Math.max(this.s.members.find(m => m.id === id)?.rev ?? 0, id === this.s.me?.memberId ? this.s.revs['g:name'] ?? 0 : 0)
  /** A refused member write: its field goes back to what the server last confirmed, unless a later write to that field is on screen. */
  private untakeMember = (id: string, field: 'role' | 'status') => (s: Slices, _before: Slices, others: boolean): Slices => {
    const was = this.confirmed.get(`member:${id}`) as MemberRecord | undefined
    return others || !was || !s.members.some(m => m.id === id) ? s : this.memberAs(id, m => ({ ...m, [field]: was[field] }))(s)
  }
  private memberAs = (id: string, f: (m: MemberRecord) => MemberRecord) => (s: Slices): Slices => ({ ...s, members: s.members.map(m => (m.id === id ? f(m) : m)) })
  private conflictMember = (k: Contract, own: 'role' | 'status') => (s: Slices, current: Record<string, unknown> | null): Slices => {
    const rec = k.ANSWERS.member.safeParse(current)
    return rec.success ? this.takeMember(s, rec.data, own) : s
  }

  private seq = 0
  inviteMember = this.needs((k, input: Parameters<AgentClient['inviteMember']>[0], opts?: Parameters<AgentClient['inviteMember']>[1]): Promise<void> => {
    const quiet = opts?.quiet === true
    const body = k.BODIES.invite.safeParse(input)
    if (!body.success) return this.refuseLocal('invalid', 'Check the name and the email.', undefined, quiet)
    const temp: MemberRecord = { id: `m_pending_${++this.seq}`, name: body.data.name, email: body.data.email.trim().toLowerCase(), title: body.data.title ?? null, role: body.data.role, status: 'invited', photo: null, rev: 1 }
    return this.write({
      apply: s => ({ ...s, members: [...s.members, temp] }),
      send: () => this.http.call({ method: 'POST', path: '/api/members/invites', schema: 'member', json: body.data }),
      // A person invited again keeps their old row: the answer replaces it, and the placeholder goes.
      done: (s, m) => { this.confirmMember(m); return { ...s, members: replaceById(s.members.filter(x => x.id !== temp.id), m) } },
      undo: s => ({ ...s, members: s.members.filter(x => x.id !== temp.id) }),
      quiet,
    })
  })

  setMemberRole = this.needs((k, id: string, role: Parameters<AgentClient['setMemberRole']>[1]): Promise<void> => {
    if (!k.BODIES.role.safeParse(role).success) return this.refuseLocal('invalid', 'A member is an Admin or a Member.')
    return this.write({
      lane: `member:${id}`,
      field: `member:${id}:role`,
      apply: this.memberAs(id, m => ({ ...m, role })),
      send: () => this.http.call({ method: 'PUT', path: `/api/members/${encodeURIComponent(id)}/role`, schema: 'member', json: k.BODIES.roleChange.parse({ role, ifRev: this.revOfRow(id) }) })
        .catch((e: unknown) => { throw HttpAgent.lastAdminRefusal(e) }),
      done: (s, m) => this.takeMember(s, m, 'role'),
      undo: this.untakeMember(id, 'role'),
      onConflict: this.conflictMember(k, 'role'),
      // Changing your own role changes what you may do.
      after: id === this.s.me?.memberId ? () => this.refreshMe() : undefined,
    })
  })

  removeMember = this.needs((k, id: string): Promise<void> => this.write({
    lane: `member:${id}`,
    field: `member:${id}:status`,
    apply: this.memberAs(id, m => ({ ...m, status: 'removed' })),
    send: () => this.http.call({ method: 'DELETE', path: `/api/members/${encodeURIComponent(id)}?ifRev=${this.revOfRow(id)}`, schema: 'member' })
      .catch((e: unknown) => { throw HttpAgent.lastAdminRefusal(e) }),
    done: (s, m) => this.takeMember(s, m, 'status'),
    undo: this.untakeMember(id, 'status'),
    onConflict: this.conflictMember(k, 'status'),
  }))

  // ----- memory (routes 44 and 45) -----

  private withForgot(s: Slices, key: string, forgotten: boolean): Slices {
    const forgot = { ...s.state.forgot }
    if (forgotten) forgot[key] = true; else delete forgot[key]
    return { ...s, state: { ...s.state, forgot } }
  }
  /** The line as the server answered it (its rev for the next write), and its forgotten mark. */
  private withLine(s: Slices, line: MemoryLine): Slices {
    const swap = (l: MemoryLine) => (l.key === line.key ? line : l)
    const memory = { team: s.memory.team.map(g => ({ ...g, lines: g.lines.map(swap) })), personal: s.memory.personal.map(swap) }
    return this.withForgot({ ...s, memory }, line.key, line.forgotten === true)
  }

  /**
   * Lines this client forgot, as the server last answered them: a list read after the forget (its own live notice brings one)
   * no longer holds the line, and its Undo needs the rev.
   */
  private forgottenLines = new Map<string, NonNullable<ReturnType<typeof findMemoryLine>>>()
  /** The line and its scope at the newest rev known: listed, or forgotten here. */
  private memoryLine(key: string) {
    const listed = findMemoryLine(this.s.memory, key)
    const forgotten = this.forgottenLines.get(key) ?? null
    return listed && forgotten ? (listed.line.rev >= forgotten.line.rev ? listed : forgotten) : listed ?? forgotten
  }

  /** Forgets a line (`true`) or undoes that, at the rev last read: a team line through route 45, a person's own through 44. */
  forgetMemory = this.needs((k, key: string, forgotten: boolean): Promise<void> => {
    const found = this.memoryLine(key)
    if (!found) return this.refuseLocal(NOT_FOUND, MESSAGE[NOT_FOUND])
    const { scope } = found
    if (forgotten) this.forgottenLines.set(key, found)
    const keep = (line: MemoryLine) => { if (this.forgottenLines.has(key)) this.forgottenLines.set(key, { line, scope }) }
    return this.write({
      lane: `memory:${key}`,
      apply: s => this.withForgot(s, key, forgotten),
      // The rev as it is when the write leaves (an earlier write on this line may have moved it).
      send: () => forgetMemoryLine(this.http, k, (this.memoryLine(key) ?? found).line, scope, forgotten),
      done: (s, line, others) => { keep(line); return others ? s : this.withLine(s, line) },
      undo: (s, before, others) => (others ? s : this.withForgot(s, key, before.state.forgot[key] === true)),
      onConflict: (s, current, others) => {
        const line = k.ANSWERS.memoryLine.safeParse(current)
        if (!line.success) return s
        keep(line.data)
        return others ? s : this.withLine(s, line.data)
      },
      // A list read since the forget lacks the line: read it again, so the line shows where it now belongs.
      after: async () => { if (!forgotten && !findMemoryLine(this.s.memory, key)) await this.refreshList('memory', true) },
    })
  })

  // ----- team memory approval (routes 77 and 78) -----

  /** The waiting list as last read: a decision says from here what waits on the line. */
  private waitingLines = new Map<string, WaitingMemory>()

  /** Route 77, read when the Team memory page opens (Admins). */
  waitingMemory = async (): Promise<WaitingMemory[]> => {
    try {
      const { facts } = await readWaitingMemory(this.http)
      this.waitingLines = new Map(facts.map(f => [f.key, f]))
      return facts
    } catch (e) {
      if (e instanceof AgentError && HttpAgent.gone(e)) this.failStatus('meta', e)
      throw e
    }
  }

  /** Route 188. What waits now is kept as the waiting list's own lines are, so a decision from the chat can name it. */
  memoryProposal = async (key: string, rev: number): Promise<ProposalStanding> => {
    const standing = await readProposal(this.http, key, rev)
    if (standing.now) this.waitingLines.set(key, standing.now)
    return standing
  }

  /**
   * Route 78: approves or rejects a waiting line at the rev it was drawn with, which a list read since doesn't move. A conflict that already shows this decision
   * (an earlier send landed and its answer was lost) is done; any other conflict rejects with `current`, and the page
   * reads the list again. An approved line joins the team's memory, so memory is read again.
   */
  reviewMemory = this.needs(async (k, key: string, rev: number, approved: boolean): Promise<void> => {
    const listed = this.waitingLines.get(key)
    if (!listed) return this.refuseLocal(NOT_FOUND, MESSAGE[NOT_FOUND])
    const line = { ...listed, rev }
    try {
      await reviewMemoryLine(this.http, k, line, approved)
    } catch (e) {
      const current = e instanceof AgentError && e.code === 'conflict' ? k.ANSWERS.memoryLine.safeParse(e.current) : null
      if (!current?.success || !reviewLanded(current.data, line.rev, approved, line)) {
        if (e instanceof AgentError && HttpAgent.gone(e)) this.failStatus('meta', e)
        throw this.fail(e)
      }
    }
    this.waitingLines.delete(key)
    if (approved) await this.refreshMemory()
  })

  /** Where the audit log downloads from. A relative path: the browser sends it to its own origin, with its sign-in. */
  auditExportUrl = (): string | null => '/api/audit/export.csv'
  /** A long log streams for longer than an ordinary call may take. A 401, or a 403 for a person who was removed, is the signed-out state. */
  downloadAuditCsv = async (): Promise<Blob> => {
    try { return (await this.http.download(this.auditExportUrl()!, 300_000)).blob } catch (e) {
      if (e instanceof AgentError && HttpAgent.gone(e)) this.failStatus('meta', e)
      throw e
    }
  }
  /** Where Export everything downloads from (route 95, data-access.ts). */
  dataExportUrl = (): string | null => dataExportPath()
  /** Route 96, before the page navigates to route 95. A 401, or a 403 for a person who was removed, is the signed-out state. */
  checkDataExport = async (): Promise<void> => {
    try { await checkDataExport(this.http) } catch (e) {
      if (e instanceof AgentError && HttpAgent.gone(e)) this.failStatus('meta', e)
      throw e
    }
  }
  signOutUrl = (): string | null => '/cdn-cgi/access/logout'

  // The Slack notice channels, routes 73 to 75. The Settings page holds the list; a refusal rejects as it came.
  // ./notifications loads on first use (the Settings page), as ./files does, so Today's first load doesn't carry it.
  listNotifyChannels = async (): Promise<NotifyChannelList> => (await import('./notifications')).readNotifyChannels(this.http)
  availableNotifyChannels = async (cursor?: string): Promise<AvailableChannels> => (await import('./notifications')).readAvailableChannels(this.http, cursor)
  saveNotifyChannels = (input: PutNotifyChannels): Promise<NotifyChannelList> => held(async () => {
    const k = this.k ?? await this.http.contract()
    try {
      const list = await (await import('./notifications')).putNotifyChannels(this.http, k, input)
      // Usage and Settings say whether the spending alert posts to an alerts channel.
      void this.refreshList('usage', true)
      return list
    } catch (e) {
      // A stale save's `current` is passed on only when it is a channel list; else the page reads the list again.
      if (!(e instanceof AgentError) || e.code !== 'conflict' || e.reason || !e.current) throw e
      const current = k.ANSWERS.notifyChannels.safeParse(e.current)
      throw new AgentError('conflict', e.message, current.success ? { current: current.data } : {})
    }
  })
  // ----- Actions, permissions and questions (routes 110, 111, 120 to 124, 140 and 141) -----
  // Plain calls (types.ts): no snapshot, no notice. ./actions loads on first use, so Today's first load doesn't carry it.

  /** Each `action.updated` the followed runs carry goes to these (`attach`). */
  protected actionListeners = new Set<(u: { actionId: string; rev: number }) => void>()
  onActionUpdated = (l: (u: { actionId: string; rev: number }) => void): (() => void) => {
    this.actionListeners.add(l)
    return () => { this.actionListeners.delete(l) }
  }
  /** Each `question.updated` the followed runs carry goes to these (`attach`). */
  protected questionListeners = new Set<(u: { questionId: string; state: Question['state'] }) => void>()
  onQuestionUpdated = (l: (u: { questionId: string; state: Question['state'] }) => void): (() => void) => {
    this.questionListeners.add(l)
    return () => { this.questionListeners.delete(l) }
  }

  /**
   * One call. A refusal comes back as it came, except that a conflict's `current` is kept only when it parses as
   * `current` says (else it is left out and the screen reads again), and a 401, or a 403 for someone who left the team,
   * puts the client in the signed-out state.
   */
  private async m2<T>(run: (m: typeof import('./actions'), k: Contract) => Promise<T>, current?: keyof Contract['ANSWERS']): Promise<T> {
    const [m, k] = await Promise.all([import('./actions'), this.k ?? this.http.contract()])
    try {
      return await run(m, k)
    } catch (e) {
      if (!(e instanceof AgentError)) throw e
      if (HttpAgent.gone(e)) this.failStatus('meta', e)
      if (e.code !== 'conflict' || e.current === undefined) throw e
      const parsed = current && e.current !== null ? k.ANSWERS[current].safeParse(e.current) : null
      throw new AgentError('conflict', e.message, { ...(e.reason ? { reason: e.reason } : {}), ...(parsed?.success ? { current: parsed.data as Record<string, unknown> } : {}) })
    }
  }
  actions = (filter?: ActionFilter): Promise<ActionCard[]> => this.m2(async m => (await m.readActions(this.http, filter)).items)
  action = (id: string): Promise<ActionCard> => this.m2(m => m.readAction(this.http, id))
  answerAction = (id: string, ifRev: number, choice: ActionChoice, covers?: AnswerCovers, changeNote?: string): Promise<ActionCard> => this.m2((m, k) => m.postAnswer(this.http, k, id, ifRev, choice, covers, changeNote), 'actionCard')
  resolveAction = (id: string, ifRev: number, outcome: ActionResolution, item?: number): Promise<ActionCard> => this.m2((m, k) => m.postResolve(this.http, k, id, ifRev, outcome, item), 'actionCard')
  withdrawAction = (id: string, ifRev: number): Promise<ActionCard> => this.m2((m, k) => m.postWithdraw(this.http, k, id, ifRev), 'actionCard')
  stopAction = (id: string, ifRev: number): Promise<ActionCard> => this.m2((m, k) => m.postStop(this.http, k, id, ifRev), 'actionCard')
  actionItems = (id: string, after: number): Promise<ActionItemsPage> => this.m2(m => m.readActionItems(this.http, id, after))
  permissions = (): Promise<Permission[]> => this.m2(m => m.readPermissions(this.http))
  removePermission = (id: string, ifRev: number): Promise<Permission[]> => this.m2((m, k) => m.postRemovePermission(this.http, k, id, ifRev), 'permission')
  questions = (): Promise<Question[]> => this.m2(m => m.readQuestions(this.http))
  settledQuestion = (id: string): Promise<Question | null> => this.m2(m => m.readSettledQuestion(this.http, id))
  answerQuestion = (id: string, answer: QuestionReply): Promise<Question> => this.m2((m, k) => m.postQuestionAnswer(this.http, k, id, answer), 'question')
  // ----- The Inhouse ceiling (routes 150 and 151); ./ceiling loads on first use. As short as it can
  // be: this file loads with Today, under its size budget (the module does the rest).
  // The import is a statement of its own: chained with `.then`, Vite's preload helper wraps the call too and an API refusal reloads the page.
  ceiling = async (): Promise<CeilingList> => { const m = await import('./ceiling'); return this.plain(() => m.readCeiling(this.http)) }
  setCeiling = (operation: string, input: UpdateCeilingInput): Promise<CeilingRow> => held(async () => { const m = await import('./ceiling'); return this.plain(() => m.putCeilingRow(this.http, operation, input)) })
  shopifyTools = async (): Promise<ToolList> => { const m = await import('./ceiling'); return this.plain(() => m.readShopifyTools(this.http)) }
  // ----- The store check's rules (routes 191 to 193) -----
  readonly checkRules: CheckRulesClient = {
    list: async () => { const m = await import('./check-rules'); return this.plain(() => m.readCheckRules(this.http)) },
    add: (rule) => held(async () => { const m = await import('./check-rules'); const k = await this.http.contract(); return this.plain(() => m.postCheckRule(this.http, k, rule)) }),
    remove: (id) => held(async () => { const m = await import('./check-rules'); return this.plain(() => m.deleteCheckRule(this.http, id)) }),
  }
  // ----- Connecting a tool by address (routes 160 to 171); ./connections loads on first call, as short as it can be -----
  readonly connections: ConnectionsClient = {
    detect: async (url) => { const m = await import('./connections'); return this.plain(() => m.detectAddress(this.http, url)) },
    prepare: (input) => held(async () => { const m = await import('./connections'); return this.plain(() => m.prepareConnection(this.http, input)) }),
    read: async (id) => { const m = await import('./connections'); return this.plain(() => m.readConnection(this.http, id)) },
    // The Tools list and the page's header read the name from the tools: read them again once the change is in.
    update: (id, input) => held(async () => { const m = await import('./connections'); const d = await this.plain(() => m.updateConnection(this.http, id, input)); await this.loadTools(true); return d }),
    draftAbout: (id) => held(async () => { const m = await import('./connections'); return this.plain(() => m.draftConnectionAbout(this.http, id)) }),
    check: (id) => held(async () => {
      const m = await import('./connections')
      try {
        const r = await this.plain(() => m.checkConnection(this.http, id))
        await this.loadTools(true)
        return r
      } catch (e) {
        // A refused credential during check moves the connection to Sign in again / Needs key: refresh tools so the badge updates.
        void this.loadTools(true).catch(() => {})
        throw e
      }
    }),
    startSignIn: (id) => held(async () => { const m = await import('./connections'); return this.plain(() => m.startConnectionSignIn(this.http, id)) }),
    // A saved app or key moves the connection's state (an app replaced over a login ends it), which the Tools list shows.
    giveCredential: (id, input) => held(async () => { const m = await import('./connections'); await this.plain(() => m.giveConnectionCredential(this.http, id, input)); await this.loadTools(true) }),
    tools: async (id, view) => { const m = await import('./connections'); return this.plain(() => m.readConnectionTools(this.http, id, view)) },
    tool: async (id, name) => { const m = await import('./connections'); return this.plain(() => m.readConnectionTool(this.http, id, name)) },
    confirmTools: (id, input) => held(async () => { const m = await import('./connections'); return this.plain(() => m.confirmConnectionTools(this.http, id, input)) }),
    setTrusted: (id, input) => held(async () => { const m = await import('./connections'); return this.plain(() => m.setConnectionTrusted(this.http, id, input)) }),
    // Unlike the steps above (the connect dialog says their refusals itself), a refused remove is told here, as a disconnect
    // is. One already gone (another admin removed it) is read again, so its row leaves. A failed read after it keeps the page.
    remove: (id) => held(async () => {
      let r: { revoked: boolean }
      try { const m = await import('./connections'); r = await m.removeConnection(this.http, id) } catch (e) {
        const err = this.fail(e)
        if (err.code === NOT_FOUND) await this.loadTools(true)
        throw err
      }
      await this.loadTools(true)
      return r
    }),
    warm: async () => { await import('./connections') },
  }
  // ----- Inhouse in Slack (routes 182 to 187); ./slack loads on first call -----
  readonly slack: SlackClient = {
    read: async () => { const m = await import('./slack'); return this.plain(() => m.readSlack(this.http)) },
    channels: async (cursor) => { const m = await import('./slack'); return this.plain(() => m.readSlackChannels(this.http, cursor)) },
    save: (input) => held(async () => { const m = await import('./slack'); return this.plain(() => m.putSlack(this.http, input)) }),
    link: () => held(async () => { const m = await import('./slack'); return this.plain(() => m.startSlackLink(this.http)) }),
    unlink: () => held(async () => { const m = await import('./slack'); return this.plain(() => m.removeSlackLink(this.http)) }),
  }
  // ----- A chat's long job (routes 100 and 101); ./jobs loads on first use -----
  /** Route 100, after the chat's own save (`createChat`) has answered: a chat started a moment ago would be a 404. */
  job = async (chatId: string): Promise<Job | null> => {
    await this.lanes.get(`chat:${chatId}`)
    const m = await import('./jobs')
    return this.plain(() => m.readChatJob(this.http, chatId))
  }
  cancelJob = async (jobId: string): Promise<Job> => { const m = await import('./jobs'); return this.plain(() => m.postCancelJob(this.http, jobId)) }
  /** A plain call's refusal comes back as it came; a 401, or a 403 for someone who left the team, signs the client out. */
  protected async plain<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run()
    } catch (e) {
      if (e instanceof AgentError && HttpAgent.gone(e)) this.failStatus('meta', e)
      throw e
    }
  }

  dictation = async () => (await import('../../dictation/device-engine')).makeDeviceEngine()
  uploadsFiles = (): boolean => true
  /** Route 39, after the chat's own save (`createChat`) has answered: the route is a 404 for a chat the server doesn't have yet. */
  uploadFile = async (chatId: string, file: File, signal?: AbortSignal): Promise<{ fileId: string; name: string }> => {
    await this.lanes.get(`chat:${chatId}`)
    try {
      // Loaded when a file is first sent: the entry's first load has a size budget (scripts/check-bundle.mjs).
      const { uploadFile } = await import('./files')
      const kept = await uploadFile(this.http, chatId, file, signal)
      return { fileId: kept.fileId, name: kept.name }
    } catch (e) {
      if (e instanceof AgentError && HttpAgent.gone(e)) this.failStatus('meta', e)
      throw e
    }
  }
  /** Routes 41, 174 and 64. A 401, or a 403 for a person who was removed, is the signed-out state, as on every other call. */
  downloadFile = async (fileId: string, o?: { preview?: boolean; library?: boolean }): Promise<{ blob: Blob; name: string | null }> => {
    try { return await (await import('./files')).downloadFile(this.http, fileId, o) } catch (e) {
      if (e instanceof AgentError && HttpAgent.gone(e)) this.failStatus('meta', e)
      throw e
    }
  }

  /** Route 64, without its bytes. An ended sign-in is the signed-out state, as on every other call. */
  checkLibraryFile = async (id: string): Promise<void> => {
    try { await this.http.check(libraryDownloadPath(id)) } catch (e) {
      if (e instanceof AgentError && HttpAgent.gone(e)) this.failStatus('meta', e)
      throw e
    }
  }

  // ---------- everything else: the stub ----------

  /** A write that isn't served yet: refused, and the person is told with an `error` notice, as `AgentClient` says of every failed write. */
  protected refuse<T = void>(): Promise<T> {
    this.notify({ type: 'error', code: 'unavailable', text: UNAVAILABLE })
    return rejected<T>()
  }

  approve = (_id: string) => this.refuse<Awaited<ReturnType<AgentClient['approve']>>>()
  editDraft = (_id: string, _body: string) => this.refuse()
  /**
   * Row 63, one file after another: each joins the list as the server kept it. The first refusal stops the rest and
   * rejects with what the person can act on (the size, the type, the name); the files already kept stay.
   */
  uploadFiles = async (files: File[]): Promise<LibraryFile[]> => {
    const kept: LibraryFile[] = []
    for (const file of files) {
      let one: LibraryFile
      try {
        one = await uploadLibraryFile(this.http, file)
      } catch (e) {
        const err = e instanceof AgentError ? e : new AgentError('unknown', MESSAGE.unknown)
        // files.ts loads lazily (Today's first-load budget, build-support/entry-without-zod.test.ts); if it can't load, the plain failure.
        const text = await import('./files').then(m => m.uploadRefusalText(file.name, err), () => `Couldn't upload ${file.name}. Try again.`)
        throw this.fail(new AgentError(err.code, text, err.reason ? { reason: err.reason } : {}))
      }
      kept.push(one)
      this.patch({ files: [one, ...this.s.files.filter(f => f.id !== one.id)].sort(byNewest) })
    }
    return kept
  }
  /** Row 64, on this page's origin. */
  fileDownloadUrl = (id: string): string | null => `${this.origin}${libraryDownloadPath(id)}`
  taskFileUrl = (id: string): string | null => `${this.origin}/api/files/${encodeURIComponent(id)}`
  filePreviewUrl = (id: string): string | null => `${this.origin}${libraryPreviewPath(id)}`
  private lastOf(s: Slices, id: string): RoutineDef['last'] {
    return (s.routines.find(x => x.id === id) ?? s.routinesGone.find(x => x.id === id))?.last
  }
  /**
   * One routine as the server answered it, in whichever list it belongs to now (`deleted`: it's in the trash). An answer
   * without `last` keeps the one on screen (a write never changes which run ended last). One older than what a read has
   * shown since changes nothing.
   */
  protected withRoutine(s: Slices, answered: RoutineDef, deleted: boolean): Slices {
    if ([...s.routines, ...s.routinesGone].some(x => x.id === answered.id && x.rev > answered.rev)) return s
    const last = answered.last ?? this.lastOf(s, answered.id)
    const r: RoutineDef = { ...answered, ...(last ? { last } : {}) }
    const live = s.routines.filter(x => x.id !== r.id)
    const gone = s.routinesGone.filter(x => x.id !== r.id)
    const at = (list: RoutineDef[], old: RoutineDef[]) => { const i = old.findIndex(x => x.id === r.id); const out = [...list]; out.splice(i < 0 ? 0 : Math.min(i, out.length), 0, r); return out }
    const routinesDeleted = { ...s.state.routinesDeleted }
    if (deleted) routinesDeleted[r.id] = true; else delete routinesDeleted[r.id]
    return { ...s, routines: deleted ? live : at(live, s.routines), routinesGone: deleted ? at(gone, s.routinesGone) : gone, state: { ...s.state, routinesDeleted } }
  }
  protected routineOf(id: string): { r: RoutineDef; deleted: boolean } | null {
    const live = this.s.routines.find(x => x.id === id)
    if (live) return { r: live, deleted: false }
    const gone = this.s.routinesGone.find(x => x.id === id)
    return gone ? { r: gone, deleted: true } : null
  }
  private withToggle(s: Slices, id: string, on: boolean): Slices {
    return { ...s, state: { ...s.state, toggles: { ...s.state.toggles, [`r:${id}`]: on } } }
  }

  /**
   * Route 53: a routine's switch, optimistic. A refusal takes it back; a stale rev puts in the routine and its switch as
   * the server has them now.
   */
  private putRoutineEnabled(k: Contract, id: string, on: boolean): Promise<void> {
    const found = this.routineOf(id)
    if (!found || found.deleted) return this.refuseLocal(NOT_FOUND, MESSAGE[NOT_FOUND])
    const was = this.s.state.toggles[`r:${id}`] ?? true
    const take = (s: Slices, st: { routine: RoutineDef; enabled: boolean }, others: boolean) => {
      const took = this.withRoutine(s, st.routine, false)
      // A delete pressed since is on screen: its own answer settles it.
      const next = this.depthOf(`routine:${id}`) > 0 ? { ...took, state: { ...took.state, routinesDeleted: s.state.routinesDeleted } } : took
      return others ? next : this.withToggle(next, id, st.enabled)
    }
    return this.write({
      lane: `routine:${id}`,
      field: `r:${id}`,
      apply: s => this.withToggle(s, id, on),
      // The rev as it is when the write leaves (an earlier write in this routine's lane may have moved it).
      send: () => setRoutineToggle(this.http, k, id, on, this.routineOf(id)?.r.rev ?? found.r.rev),
      done: (s, st, others) => take(s, st, others),
      undo: (s, _before, others) => (others ? s : this.withToggle(s, id, was)),
      onConflict: (s, current, others) => {
        const st = k.ANSWERS.routineState.safeParse(current)
        return st.success ? take(s, st.data, others) : s
      },
    })
  }
}
