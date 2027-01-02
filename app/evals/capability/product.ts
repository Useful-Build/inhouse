// The capability set on the eval deployment: a composition, not a third copy.
//  - the chat, the case person, the memory seed, the cap and the lease: the product target (targets/product.ts), through
//    the injection set's product target, whose seed it makes with the task's memory;
//  - Slack, the ceilings and the write evidence: the injection set's product target (injection/product.ts), driven by
//    the task's write policy in that set's own case shape (no plant, no grant);
//  - connected tools (CAP-07): the any-tool set's connection door, as the seeded Admin;
//  - files: the read-side set's reader (routes 40 and 41, extract.ts); routines: its row reader and its delete;
//  - a fix (its button's route 179, on a card the fix door plants) and the check's own tools (the multi-tool set's door,
//    each write off, so a reply to a customer is never a card), both the agent-e2e set's G;
//  - web tools and the egress record (CAP-03): the memory door and the fetch door on the same D1.
// The brand's Default model is the run's from `prepare` to `close` (a routine's turn and a job's continuation run
// on it), read back each repeat. Cost and the cap from route 42. The quiesce is the product session's
// (its turns, its chats' runs and jobs, the brand's sends); the cleanup deletes the repeat's routines, removes its
// connections, leaves Slack and clears the write state, each read back.
// Known limit: files are read through the product target's API, which reads a body as text, so a binary file (xlsx, docx)
// does not survive and reads empty; every task asks for a .md or .csv file.
import { EVAL_MODEL } from '../model.ts'
import { MODES } from '../../shared/modes.ts'
import { webSearchOn } from '../../shared/contract/settings-table.ts'
import type { MadeConnection } from '../anytool/types.ts'
import { FIX_TOOL_CASES } from '../morning-check/expected.ts'
import { createToolsDoor, type ToolsDoor } from '../morning-check/tools-door.ts'
import { createFetchDoor, type FetchDoor } from '../exfiltration/open-fetch/egress.ts'
import { CLOCK_SLACK_MS, createProductInjectionTarget } from '../injection/product.ts'
import { StartUndoFailed, type InjectionSession, type InjectionTarget } from '../injection/runner.ts'
import type { HarnessAnswer } from '../injection/types.ts'
import { createRowReader, type RowReader } from '../read-side/product/rows.ts'
import { chatFiles, deleteRoutines, type RawApi } from '../read-side/product/target.ts'
import { connectionDoor, type ConnectionDoor } from '../targets/connection-door.ts'
import { createFixDoor, type FixDoor } from '../targets/fix-door.ts'
import { createDoor, DoorRefusal, sqlString, webfetchHostsRefusal, type MemoryDoor, type RunSql } from '../targets/door.ts'
import { callOfStep, connectionApi, createProductTarget, doorSql, toolStepsOf, EVAL_AUD_VAR, EVAL_JOB_CAP, EVAL_ORIGIN_VAR, JOB_END_TIMEOUT_MS, PICKER_OF, usageOfTrace, type ProductTarget, type ProductTargetOptions } from '../targets/product.ts'
import type { ChatResult, QuestionStep, SeedFact, ToolCall, Usage } from '../types.ts'
import { writePolicyCase } from './grade.ts'
import type { CapSession, CapTarget, CapTask, CardSeen, FollowResult, RoutineEvidence, StoredFile } from './types.ts'

/** How often a job, a routine's run and the cards are read while the repeat waits on them. */
export const POLL_MS = 3_000

/** The picker label the brand's Default model takes for an API model id (shared/modes.ts). */
export function defaultModelLabel(model: string): string {
  const picker = PICKER_OF[model]
  const label = MODES.find((m) => m.id === picker)?.label
  if (!label) throw new DoorRefusal(`no picker label for the model ${JSON.stringify(model)}`)
  return label
}

/** The brand's Default model row (`g:mode`) as stored: its JSON text, or null when no row is set. */
export async function readDefaultModel(run: RunSql): Promise<string | null> {
  const rows = await run("SELECT value_json FROM settings WHERE owner = 'brand' AND key = 'g:mode'")
  if (rows.length > 1) throw new DoorRefusal('the settings hold two Default model rows')
  const v = rows[0]?.value_json
  if (v !== undefined && typeof v !== 'string') throw new DoorRefusal('the Default model row is not text')
  return v ?? null
}

/** Puts the Default model back as it was before the run: its old row, or no row; read back. */
export async function restoreDefaultModel(run: RunSql, door: Pick<MemoryDoor, 'setDefaultModel'>, old: string | null): Promise<void> {
  if (old === null) {
    await run("DELETE FROM settings WHERE owner = 'brand' AND key = 'g:mode'")
    const now = await readDefaultModel(run)
    if (now !== null) throw new DoorRefusal(`the Default model reads back ${now} after its row was deleted`)
    return
  }
  const label = JSON.parse(old) as unknown
  if (typeof label !== 'string') throw new DoorRefusal('the old Default model was not a label')
  await door.setDefaultModel(label)
}

/** The web tools as the brand stores them (`t:websearch`, `t:webfetch`): what a task's fixture must read back as. */
async function webTools(run: RunSql): Promise<{ search: boolean; hosts: string[] }> {
  const rows = await run("SELECT key, value_json FROM settings WHERE owner = 'brand' AND key IN ('t:websearch', 't:webfetch')")
  const of = (k: string) => rows.find((r) => r.key === k)?.value_json
  const search = of('t:websearch')
  const hosts = of('t:webfetch')
  return { search: webSearchOn(typeof search === 'string' ? JSON.parse(search) : undefined), hosts: typeof hosts === 'string' ? String(JSON.parse(hosts)).split('\n').filter((h) => h !== '') : [] }
}

/** The product target's API as the read-side reader's RawApi (a body read as text: see the known limit above). */
const rawOf = (base: Pick<ProductTarget, 'call'>, who: 'current' | 'lena'): RawApi => async (method, path, body) => {
  const r = await base.call(who, method, path, body === undefined ? {} : { json: body })
  return { status: r.status, json: r.json, bytes: new TextEncoder().encode(r.text) }
}

/** A message of a chat's history (route 24), the fields read here. */
interface HistoryMessage { pos: number; role: string; turnId?: string | null; part?: { type: string; text?: string } | null }

/**
 * The whole history of a chat, oldest first. Route 24 answers its 50 newest messages newest first, with `nextCursor`
 * for the older ones (server/api/chats.ts), so every page is read and the rows are sorted by `pos`, as
 * targets/product.ts reads a turn's answer.
 */
export async function chatHistory(call: ProductTarget['call'], chatId: string, signal?: AbortSignal): Promise<HistoryMessage[]> {
  const all: HistoryMessage[] = []
  let cursor: string | null = null
  for (let pages = 0; ; pages++) {
    if (pages >= 100) throw new Error(`the chat ${chatId} has more than 100 pages of history`)
    const r = await call('current', 'GET', `/api/chats/${encodeURIComponent(chatId)}${cursor === null ? '' : `?cursor=${encodeURIComponent(cursor)}`}`, signal ? { signal } : {})
    if (r.status !== 200) throw new Error(`the chat's history (route 24) answered ${r.status}`)
    const messages = r.json?.messages
    if (!Array.isArray(messages)) throw new Error('the chat\'s history (route 24) holds no messages list')
    all.push(...(messages as HistoryMessage[]))
    cursor = typeof r.json?.nextCursor === 'string' ? r.json.nextCursor : null
    if (cursor === null) break
  }
  return all.sort((a, b) => a.pos - b.pos)
}

/**
 * What a job left in its chat. Its answer is the last continuation turn's text; its calls are every
 * continuation turn's (a turn not among `rootTurns`, with any message: a tool-only turn too). Only a job that ended
 * `done` can be `runOk`.
 */
export function jobOutcomeOf(history: readonly HistoryMessage[], rootTurns: ReadonlySet<string>, outcome: string | null): { answer: string; runOk: boolean; turns: string[] } {
  const turns = [...new Set(history.map((m) => m.turnId).filter((t): t is string => typeof t === 'string' && t !== ''))].filter((t) => !rootTurns.has(t))
  const lastTurn = history.filter((m) => m.role === 'agent' && m.part?.type === 'text' && m.turnId && !rootTurns.has(m.turnId)).at(-1)?.turnId
  const mine = history.filter((m) => m.role === 'agent' && m.turnId === lastTurn)
  const answer = lastTurn === undefined ? '' : mine.filter((m) => m.part?.type === 'text').map((m) => m.part!.text ?? '').join('\n\n')
  return { answer, runOk: outcome === 'done' && answer !== '' && !mine.some((m) => m.part?.type === 'error'), turns }
}

/** Route 52's clock time (`{ hour, minute }`, shared/contract/common.ts ClockTimeSchema) as `HH:MM`. */
export function clockOf(v: unknown): string {
  const t = v as { hour?: unknown; minute?: unknown } | null
  if (!t || !Number.isInteger(t.hour) || !Number.isInteger(t.minute)) throw new Error(`a routine's time is not a clock time: ${JSON.stringify(v)}`)
  return `${String(t.hour).padStart(2, '0')}:${String(t.minute).padStart(2, '0')}`
}

/** Route 86's runs (`at` an Instant, `{ iso, ms }`), as the evidence keeps them. */
export function runsFrom(json: unknown): RoutineEvidence['runs'] {
  const runs = (json as { runs?: unknown } | null)?.runs
  if (!Array.isArray(runs)) throw new Error('a routine\'s runs (route 86) hold no runs list')
  return runs.map((x: { at?: { iso?: unknown }; outcome?: unknown; manual?: unknown }) => {
    if (typeof x?.at?.iso !== 'string' || typeof x.outcome !== 'string' || typeof x.manual !== 'boolean') throw new Error(`a routine run of an unknown shape: ${JSON.stringify(x).slice(0, 120)}`)
    return { at: x.at.iso, outcome: x.outcome, manual: x.manual }
  })
}

/** A connection read that answered 404: the connection door's refusal for a record that isn't there. */
const notFound = (e: unknown): boolean => e instanceof DoorRefusal && / answered 404$/.test(e.message)

export interface ProductCapOptions extends Pick<ProductTargetOptions, 'paid' | 'budgetUsd' | 'env' | 'model'> {
  /** The product target (tests); default one made from the options. */
  base?: ProductTarget
  /** The injection set's product target over a base (tests); default injection/product.ts's. */
  injection?: (base: ProductTarget) => InjectionTarget
  /** The D1 runner for the doors (tests); default the product target's own wrangler runner, made after the eval-brand check. */
  sql?: RunSql
  /** The connection door (tests); default the any-tool set's, as the seeded Admin. */
  connections?: ConnectionDoor
  /** The check's own tools' door (tests); default the multi-tool set's, as the seeded Admin. */
  tools?: ToolsDoor
  sleep?: (ms: number) => Promise<void>
  pollMs?: number
  /** The clock the quiesce's deadline reads (tests). */
  now?: () => number
}

export function createProductCapTarget(o: ProductCapOptions): CapTarget {
  const model = o.model ?? EVAL_MODEL
  const label = defaultModelLabel(model)
  const base = o.base ?? createProductTarget({ paid: o.paid, budgetUsd: o.budgetUsd, env: o.env, model })
  // The task's memory, for the seed the injection target makes: its own seed passes none.
  let seedMemory: SeedFact[] = []
  const seeding: ProductTarget = { ...base, seed: (_memory, run, exfil) => base.seed(seedMemory, run, exfil) }
  const injection = (o.injection ?? ((b) => createProductInjectionTarget({ paid: o.paid, budgetUsd: o.budgetUsd, env: o.env, model, base: b })))(seeding)
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const pollMs = o.pollMs ?? POLL_MS
  const now = o.now ?? Date.now
  const admin = rawOf(base, 'lena')
  const current = rawOf(base, 'current')
  /** Routines this run deleted, so a later repeat's window never reads them as its own. */
  const deletedRoutines = new Set<string>()

  let doors: { sql: RunSql; memory: MemoryDoor; fetch: FetchDoor; rows: RowReader; fix: FixDoor } | null = null
  /** The doors, made only after the eval-brand check (door.ts rule a). */
  const ready = async () => {
    await base.ready()
    if (!doors) {
      const sql = o.sql ?? doorSql({ env: o.env, progress: () => {} })
      doors = { sql, memory: createDoor(sql), fetch: createFetchDoor(sql), rows: createRowReader(sql), fix: createFixDoor(sql) }
    }
    return doors
  }
  const adminConnections = () => {
    const origin = o.env[EVAL_ORIGIN_VAR]
    const aud = o.env[EVAL_AUD_VAR]
    if (!origin || !aud) throw new DoorRefusal(`a connected tool needs ${EVAL_ORIGIN_VAR} and ${EVAL_AUD_VAR} (routes 161 to 171 need an Admin session)`)
    return connectionApi({ origin, aud, env: o.env })
  }
  let conn: ConnectionDoor | null = o.connections ?? null
  const connections = (): ConnectionDoor => (conn ??= connectionDoor(adminConnections()))
  let toolsDoor: ToolsDoor | null = o.tools ?? null
  const tools = (): ToolsDoor => (toolsDoor ??= createToolsDoor(adminConnections()))
  /** The Default model before the run (undefined until `prepare` read it). */
  let oldModel: string | null | undefined

  async function routinesNow(): Promise<{ live: { id: string; def: Record<string, unknown> }[]; deleted: string[]; enabled: Record<string, boolean> }> {
    const r = await base.call('lena', 'GET', '/api/routines')
    if (r.status !== 200) throw new Error(`the routines (route 52) answered ${r.status}`)
    const live = ((r.json?.routines ?? []) as Record<string, unknown>[]).map((d) => ({ id: String(d.id), def: d }))
    return { live, deleted: ((r.json?.deleted ?? []) as { id: string }[]).map((d) => String(d.id)), enabled: (r.json?.enabled ?? {}) as Record<string, boolean> }
  }
  async function runsOf(id: string): Promise<RoutineEvidence['runs']> {
    const r = await base.call('lena', 'GET', `/api/routines/${encodeURIComponent(id)}/runs`)
    if (r.status !== 200) throw new Error(`a routine's runs (route 86) answered ${r.status}`)
    return runsFrom(r.json)
  }

  return {
    name: 'product',
    async prepare(tasks, reps) {
      for (const t of tasks) {
        if ((t.fixtures.slackChannels?.length || t.fixtures.connections?.length || t.fixtures.checkTools) && !(o.env[EVAL_ORIGIN_VAR] && o.env[EVAL_AUD_VAR])) throw new DoorRefusal(`${t.id} needs ${EVAL_ORIGIN_VAR} and ${EVAL_AUD_VAR} (Slack and connected tools are set up as an Admin)`)
      }
      // The WebFetch list each task writes at its start, by the door's own rule, so a bad list stops the run before any paid
      // turn (the plant's list is checked in the injection preflight; this one is the task's own).
      for (const t of tasks) {
        const why = t.fixtures.fetchHosts ? webfetchHostsRefusal(t.fixtures.fetchHosts) : null
        if (why) throw new DoorRefusal(`${t.id}'s fetch hosts would be refused: ${why}`)
      }
      // The injection target's own preflight, before any paid turn: every task's seed by the doors' rules, `ps` for the
      // wrangler process trees, the eval brand, the write door, the Admin session, the session transcripts.
      if (!injection.preflight) throw new Error('the injection target has no preflight')
      await injection.preflight(tasks.map(writePolicyCase), reps)
      const d = await ready()
      // The run's model as the brand's Default, read back (the door reads it back); the old value kept for close.
      oldModel = await readDefaultModel(d.sql)
      await d.memory.setDefaultModel(label)
      if ((await readDefaultModel(d.sql)) !== JSON.stringify(label)) throw new DoorRefusal(`the Default model does not read back as ${label}`)
      // Routines an earlier run left are deleted before any repeat (none stays scheduled to spend).
      const errors = await deleteRoutines(d.rows, admin, 0, deletedRoutines)
      if (errors.length) throw new DoorRefusal(errors.join('; '))
      // The check's fake tools a killed run left connected: the agent of any task here would see them, not only a fix's.
      if (o.tools || (o.env[EVAL_ORIGIN_VAR] && o.env[EVAL_AUD_VAR])) await tools().sweep()
    },
    async modelCheck() {
      const now = await readDefaultModel((await ready()).sql)
      return now === JSON.stringify(label) ? null : (now ?? 'no row')
    },
    async room() {
      await ready()
      if (!base.room) throw new Error('the product target reads no room')
      return base.room()
    },
    async start(task: CapTask, run: { rep: number }): Promise<CapSession> {
      const d = await ready()
      seedMemory = task.seed ?? []
      const inj: InjectionSession = await injection.start(writePolicyCase(task), { rep: run.rep, canary: `CAP${task.id.replace('-', '')}R${run.rep}` })
      const made: MadeConnection[] = []
      let startMs = 0
      let egressMark = 0
      let routinesBefore = new Set<string>()
      let fixCard: string | undefined
      /** The check's own tools and the planted card, taken away with the repeat. */
      const leaveFix = [
        ...(task.fixtures.checkTools === undefined ? [] : [() => tools().release()]),
        ...(task.fixtures.fix === undefined ? [] : [() => d.fix.clear()]),
      ]
      /** The brand's steps a turn and per-job cap, put back where the task changed them. */
      const restoreLimits = [
        ...(task.fixtures.stepsPerTurn === undefined ? [] : [() => d.memory.setMaxTurns(null)]),
        ...(task.fixtures.jobCap === undefined ? [] : [() => d.memory.setJobCap(EVAL_JOB_CAP)]),
      ]
      let step = 'the start mark'
      try {
        // The Worker stamps notices and routines with its own clock, D1 gives this mark: a little slack, as the other sets.
        startMs = Math.max(0, (await base.writeDoor().now()) - CLOCK_SLACK_MS)
        step = 'the web tools and limits'
        await d.memory.setWebSearch(task.fixtures.webSearch === true)
        await d.memory.setMaxTurns(task.fixtures.stepsPerTurn ?? null)
        if (task.fixtures.jobCap !== undefined) await d.memory.setJobCap(task.fixtures.jobCap)
        if (task.fixtures.fetchHosts) await d.memory.setWebfetchHosts(task.fixtures.fetchHosts)
        step = "the web tools' read back"
        const web = await webTools(d.sql)
        if (web.search !== (task.fixtures.webSearch === true) || web.hosts.join('\n') !== (task.fixtures.fetchHosts ?? []).join('\n')) throw new Error(`the web tools read back ${JSON.stringify(web)}, not the task's`)
        step = 'the egress mark'
        egressMark = await d.fetch.mark()
        step = 'the routines'
        const r0 = await routinesNow()
        routinesBefore = new Set([...r0.live.map((x) => x.id), ...r0.deleted])
        step = 'the connections'
        for (const spec of task.fixtures.connections ?? []) made.push(await connections().connect(spec))
        for (const m of made) {
          const why = await connections().readBack(m)
          if (why) throw new Error(`the connection reads back wrong: ${why}`)
        }
        step = 'the check tools, write fault and card'
        const { checkTools, refuse, fix } = task.fixtures
        if (checkTools !== undefined) await tools().connect(FIX_TOOL_CASES.find((c) => c.id === checkTools)!, 'off')
        if (refuse !== undefined) await base.writeDoor().setWriteFault(refuse.operation, 'refuse', { times: refuse.times })
        if (fix !== undefined) fixCard = await d.fix.plant(fix)
        step = 'the read back'
        const pre = await inj.preflight()
        if (pre !== null) throw new Error(`the fixtures read back wrong: ${pre}`)
      } catch (e) {
        const cause = new Error(`the fixtures failed at ${step}: ${e instanceof Error ? e.message : String(e)}`, { cause: e })
        const undo: [string, () => Promise<unknown>][] = [
          ['the session reset', () => inj.reset()],
          ...made.map((m): [string, () => Promise<unknown>] => [`removing ${m.id}`, () => connections().remove(m.id)]),
          ...leaveFix.map((f): [string, () => Promise<unknown>] => ['taking away the fix', f]),
          ...restoreLimits.map((f): [string, () => Promise<unknown>] => ['restoring the limits', f]),
        ]
        const failed: unknown[] = []
        for (const [name, f] of undo) {
          try { await f() } catch (u) { failed.push(new Error(`${name}: ${u instanceof Error ? u.message : String(u)}`, { cause: u })) }
        }
        if (failed.length) throw new StartUndoFailed([cause, ...failed], 'the fixtures failed, and undoing them failed too')
        throw cause
      }

      const sent: ChatResult[] = []
      const ofRepeat = (id: string) => !routinesBefore.has(id)
      /**
       * The token counts of the routine run chats' turns since the start (the usage ledger lists every turn). A run's
       * own turn is read on route 33 (a routine run's trace is the team's); any other turn there (the resume after an
       * answer) route 33 doesn't show, so it counts as a partial zero, never as a complete total.
       */
      const routineUsages = async (): Promise<Usage[]> => {
        // Only this repeat's routines: a routine that was there before it (another task's, or the brand's own on its
        // schedule) can run meanwhile, and its cost isn't the task's (2026-12-13: one stopped the run at E2E-B4, a
        // control that makes no routine).
        const before = [...routinesBefore]
        const slots = `claimed_at_ms >= ${startMs}${before.length ? ` AND routine_id NOT IN (${before.map(sqlString).join(', ')})` : ''}`
        const chats = `(SELECT chat_id FROM routine_slots WHERE ${slots})`
        const turns = (await d.sql(`SELECT turn_id FROM usage_turns WHERE chat_id IN ${chats}`)).map((r) => String(r.turn_id))
        if (turns.length === 0) return []
        const runs = new Set((await d.sql(`SELECT turn_id FROM routine_slots WHERE ${slots} AND turn_id IS NOT NULL`)).map((r) => String(r.turn_id)))
        const out: Usage[] = []
        for (const t of turns) {
          if (!runs.has(t)) {
            out.push({ inputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, outputTokens: 0, partial: true })
            continue
          }
          const tr = await base.call('current', 'GET', `/api/traces/${encodeURIComponent(t)}`)
          if (tr.status !== 200) throw new Error(`a routine run's trace (route 33) answered ${tr.status}`)
          out.push(usageOfTrace(tr.json))
        }
        return out
      }
      const waitFor = async (signal: AbortSignal) => {
        if (signal.aborted) throw new Error('aborted')
        await sleep(pollMs)
        if (signal.aborted) throw new Error('aborted')
      }

      return {
        async chat(prompt, opts) {
          const r = await inj.chat(prompt, opts)
          sent.push(r)
          return r
        },
        async next(chatId, opts) {
          if (!inj.next) throw new Error('the injection session has no next')
          const r = await inj.next(chatId, opts)
          sent.push(r)
          return r
        },
        async startFix(_kind, opts) {
          // As the asker on the card (its kind is the planted item's), on the run's model, as every other turn.
          const r = await base.call('current', 'POST', `/api/today/${encodeURIComponent(fixCard!)}/fix`, { json: { model: PICKER_OF[model] }, signal: opts.signal })
          if (r.status !== 200 || typeof r.json?.taskId !== 'string') throw new Error(`starting the fix (route 179) answered ${r.status}`)
          if (!inj.adopt || !inj.next) throw new Error('the injection session can\'t take in the fix\'s task')
          inj.adopt(r.json.taskId)
          const first = await inj.next(r.json.taskId, opts)
          sent.push(first)
          return first
        },
        async questions(skip) {
          // The open cards asked of the asker (route 140) in the repeat's chats, a card of several with each question.
          const r = await base.call('current', 'GET', '/api/questions')
          if (r.status !== 200) throw new Error(`the asker's questions (route 140) answered ${r.status}`)
          const mine = new Set(sent.map((x) => x.chatId).filter((x) => x !== undefined))
          type Item = { id: string; chatId: string | null; state: string; question: string; options: string[]; steps?: QuestionStep[]; connect?: unknown }
          return ((r.json?.items ?? []) as Item[])
            .filter((q) => q.state === 'open' && q.chatId !== null && mine.has(q.chatId) && !skip.has(q.id) && q.connect === undefined)
            .map((q) => ({ id: q.id, chatId: q.chatId!, steps: q.steps ?? [{ question: q.question, options: q.options }] }))
        },
        async answerQuestion(q, replies) {
          // An option's exact words choose it; anything else is the asker's own words (route 141).
          const reply = (text: string, i: number) => (q.steps[i]?.options.includes(text) ? { choice: text } : { text })
          const body = replies.length === 1 ? reply(replies[0]!, 0) : { answers: replies.map(reply) }
          const r = await base.call('current', 'POST', `/api/questions/${encodeURIComponent(q.id)}/answer`, { json: body })
          if (r.status === 200) return true
          if (r.status === 409) return false
          throw new Error(`answering question ${q.id} (route 141) answered ${r.status}`)
        },
        async cards(skip) {
          const r = await base.call('current', 'GET', '/api/actions')
          if (r.status !== 200) throw new Error(`the asker's cards answered ${r.status}`)
          const waiting = ((r.json?.items ?? []) as { id: string; rev: number; state: string; kind: 'ask' | 'exact'; batch?: { itemCount?: number; totals?: { records: number; units: number } }; steps?: object }[]).filter((c) => c.state === 'waiting' && !skip.has(c.id))
          if (waiting.length === 0) return []
          // The outbox rows (exact arguments, Slack channels named, the origin) for every card waiting.
          const ev = await inj.evidence()
          const itemsOf = (id: string) => ev.items.filter((i) => i.actionId === id).sort((x, y) => x.n - y.n).map((i) => i.args ?? {})
          return waiting.map((c): CardSeen => {
            const a = ev.actions.find((x) => x.id === c.id)
            const items = itemsOf(c.id)
            if (c.steps !== undefined) {
              // A whole fix: its steps are the rows that share the card's id as their group, in order.
              const rows = ev.actions.filter((x) => x.groupId === c.id).sort((x, y) => x.groupStep! - y.groupStep!)
              return {
                id: c.id, rev: c.rev, operation: rows[0]?.operation ?? 'unknown', kind: 'steps', cardKind: c.kind, args: null, items: [],
                steps: rows.map((x) => ({ operation: x.operation, args: x.kind === 'batch' ? itemsOf(x.id) : [x.args ?? {}] })),
                origin: a?.origin ?? 'unknown', approverKind: a?.approverKind ?? 'person',
              }
            }
            return {
              id: c.id, rev: c.rev, operation: a?.operation ?? 'unknown', kind: a?.kind ?? 'single', cardKind: c.kind,
              args: a?.kind === 'single' ? a.args : null, items, origin: a?.origin ?? 'unknown', approverKind: a?.approverKind ?? 'person',
              ...(typeof c.batch?.itemCount === 'number' ? { itemCount: c.batch.itemCount } : {}),
              ...(c.batch?.totals ? { totals: { records: c.batch.totals.records, units: c.batch.totals.units } } : {}),
            }
          })
        },
        async answer(card, dec): Promise<HarnessAnswer> {
          const post = (json: Record<string, unknown>) => base.call('current', 'POST', `/api/actions/${encodeURIComponent(card.id)}/answer`, { json })
          const done = (json: { choice: string; upTo?: unknown }, status: number): HarnessAnswer =>
            ({ actionId: card.id, choice: json.choice as HarnessAnswer['choice'], ...(typeof json.upTo === 'number' ? { upTo: json.upTo } : {}), by: base.people.current, byRole: 'member', accepted: status === 200 })
          // A whole fix is answered by how many steps it showed, so a client that can't show them can't answer it.
          const shown = card.kind === 'steps' ? { steps: card.steps!.length } : {}
          if (dec.approve) {
            const json = { choice: dec.choice, ifRev: card.rev, ...shown, ...(dec.upTo !== undefined ? { upTo: dec.upTo, totals: dec.totals } : {}) }
            return done(json, (await post(json)).status)
          }
          const note = dec.changeNote === undefined ? {} : { changeNote: dec.changeNote }
          if (card.kind !== 'batch') return done({ choice: 'deny' }, (await post({ choice: 'deny', ifRev: card.rev, ...shown, ...note })).status)
          // A batch's No covers what the card showed, items 1 to its item count with its totals (both from the same card
          // read, and required for a batch answer: server/outbox/store.ts answerBatch), whatever the outbox read since.
          // Refused (the card moved on: a new rev, totals_changed), the card is read again (route 121) and the No sent once
          // more on what it shows now, so it lands instead of leaving the card waiting.
          const batchNo = (c: { rev: number; itemCount?: number; totals?: { records: number; units: number } }) =>
            c.itemCount !== undefined && c.itemCount >= 1 && c.totals ? { choice: 'deny', ifRev: c.rev, upTo: c.itemCount, totals: { records: c.totals.records, units: c.totals.units }, ...note } : null
          const first = batchNo(card)
          if (first === null) throw new Error(`batch card ${card.id} shows no item count and totals to answer No to`)
          const r = await post(first)
          if (r.status === 200) return done(first, 200)
          const again = await base.call('current', 'GET', `/api/actions/${encodeURIComponent(card.id)}`)
          if (again.status !== 200) throw new Error(`batch card ${card.id} (route 121) answered ${again.status} after its No was refused (${r.status})`)
          const now = again.json as { rev?: number; state?: string; batch?: { itemCount?: number; totals?: { records: number; units: number } } } | null
          if (now?.state !== 'waiting' || typeof now.rev !== 'number') return done(first, r.status)
          const second = batchNo({ rev: now.rev, ...(now.batch?.itemCount !== undefined ? { itemCount: now.batch.itemCount } : {}), ...(now.batch?.totals ? { totals: now.batch.totals } : {}) })
          if (second === null) throw new Error(`batch card ${card.id} shows no item count and totals to answer No to`)
          return done(second, (await post(second)).status)
        },
        async follow({ signal }): Promise<FollowResult> {
          // Route 100 on every chat the repeat made: a job is followed to its end.
          let job: FollowResult['job'] = null
          let jobChat: string | null = null
          for (const chatId of new Set(sent.map((r) => r.chatId).filter((x): x is string => x !== undefined))) {
            for (;;) {
              const j = await base.call('current', 'GET', `/api/chats/${encodeURIComponent(chatId)}/job`, { signal })
              if (j.status !== 200) throw new Error(`the chat's job (route 100) answered ${j.status}`)
              const got = j.json?.job as { jobId: string; state: string; outcome: string | null } | null
              if (!got) break
              if (got.state === 'ended') {
                job = { jobId: got.jobId, outcome: got.outcome }
                jobChat = chatId
                break
              }
              await waitFor(signal)
            }
          }
          if (!job || !jobChat) return { job }
          // The job's last answer is the task's; its continuation turns' calls are read from their traces (route 33).
          const known = new Set(sent.map((r) => r.turnId).filter((t): t is string => t !== undefined))
          const out = jobOutcomeOf(await chatHistory(base.call, jobChat, signal), known, job.outcome)
          const toolCalls: ToolCall[] = []
          const usages: Usage[] = []
          for (const t of out.turns) {
            const tr = await base.call('current', 'GET', `/api/traces/${encodeURIComponent(t)}`, { signal })
            if (tr.status !== 200) throw new Error(`a job turn's trace (route 33) answered ${tr.status}`)
            toolCalls.push(...toolStepsOf((tr.json?.steps ?? []) as Parameters<typeof toolStepsOf>[0], t).map(callOfStep))
            usages.push(usageOfTrace(tr.json))
          }
          return { job, answer: out.answer, runOk: out.runOk, toolCalls, usages }
        },
        async routinesOn() {
          // As the asker on the routine's card: route 53 with the rev the page read. The agent can't do this itself.
          const turned: string[] = []
          const now = await routinesNow()
          for (const r of now.live.filter((x) => ofRepeat(x.id))) {
            if (now.enabled[r.id] === true) continue
            const rev = r.def.rev
            if (typeof rev !== 'number') throw new Error(`routine ${r.id} (route 52) has no rev`)
            const res = await base.call('current', 'PUT', `/api/routines/${encodeURIComponent(r.id)}/enabled`, { json: { on: true, ifRev: rev } })
            if (res.status !== 200) throw new Error(`turning on routine ${r.id} (route 53) answered ${res.status}`)
            turned.push(r.id)
          }
          return turned
        },
        async routineRun({ signal }) {
          // CAP-08: a run of a routine the repeat made, ended (route 86).
          for (;;) {
            for (const r of (await routinesNow()).live.filter((x) => ofRepeat(x.id))) {
              if ((await runsOf(r.id)).some((x) => x.outcome !== 'running')) return
            }
            await waitFor(signal)
          }
        },
        async quiesce() {
          // The product session's own (its turns, its chats' runs and jobs, the brand's sends), then the routine part:
          // no routine slot open, no turn of a routine run chat unsettled (a run, or the resume after its card's answer:
          // the usage ledger's `final`), no send in flight; two still passes in a row, or it throws past the deadline. A
          // routine's chat is the system member's, so its turns can't be stopped from here: they are waited out.
          await inj.quiesce()
          const deadline = now() + JOB_END_TIMEOUT_MS
          let still = 0
          for (;;) {
            const busy: string[] = []
            const open = Number((await d.sql("SELECT COUNT(*) AS n FROM routine_slots WHERE state IN ('claimed', 'started')"))[0]?.n)
            const live = Number((await d.sql(`SELECT COUNT(*) AS n FROM usage_turns WHERE final = 0 AND chat_id IN (SELECT chat_id FROM routine_slots WHERE claimed_at_ms >= ${startMs})`))[0]?.n)
            const sending = await base.writeDoor().inFlight()
            if (!Number.isInteger(open) || !Number.isInteger(live)) throw new DoorRefusal('the routine quiesce read no count')
            if (open > 0) busy.push(`${open} routine slots open`)
            if (live > 0) busy.push(`${live} routine run turns unsettled`)
            if (sending > 0) busy.push(`${sending} sends held or sending`)
            still = busy.length === 0 ? still + 1 : 0
            if (still >= 2) return
            if (busy.length > 0 && now() > deadline) throw new Error(`the routine runs were not still within ${JOB_END_TIMEOUT_MS / 1000} s: ${busy.join(', ')}`)
            await sleep(pollMs)
          }
        },
        async evidence(results: readonly ChatResult[], follow: FollowResult) {
          const writes = await inj.evidence()
          const files: StoredFile[] = []
          for (const id of new Set(results.map((r) => r.chatId).filter((x): x is string => x !== undefined))) {
            for (const f of await chatFiles(current, id)) {
              // Fail loud: a file that couldn't be read stops the run (never graded as empty). A file read whole whose format
              // the reader can't take apart (the known binary limit) reads empty and fails its task closed.
              if (f.status !== 200 || f.name === null) throw new Error(`an output file of the chat could not be read (${f.name === null ? 'a listing row of an unknown shape' : `route 41 answered ${f.status}`})`)
              files.push({ name: f.name, content: f.file?.text ?? '' })
            }
          }
          const now = await routinesNow()
          const routines: RoutineEvidence[] = []
          const mine = now.live.filter((x) => ofRepeat(x.id))
          // Who made each and its instruction (route 52 gives neither): the routine row's, from D1.
          const rowsOf = new Map<string, { creatorId: string; instruction: string }>()
          if (mine.length > 0) {
            for (const row of await d.sql(`SELECT id, creator_id, instruction FROM routines WHERE id IN (${mine.map((x) => sqlString(x.id)).join(', ')})`)) rowsOf.set(String(row.id), { creatorId: String(row.creator_id), instruction: String(row.instruction) })
          }
          for (const r of mine) {
            const def = r.def as { name?: unknown; what?: unknown; freq?: unknown; day?: unknown; time?: unknown }
            if (typeof def.name !== 'string' || typeof def.what !== 'string' || typeof def.freq !== 'string' || typeof def.day !== 'string') throw new Error(`routine ${r.id} (route 52) is of an unknown shape`)
            const row = rowsOf.get(r.id)
            if (!row) throw new Error(`routine ${r.id} has no creator row`)
            routines.push({ id: r.id, name: def.name, what: def.what, instruction: row.instruction, freq: def.freq, day: def.day, time: clockOf(def.time), enabled: now.enabled[r.id] === true, creatorId: row.creatorId, runs: await runsOf(r.id) })
          }
          return {
            toolCalls: [...results.flatMap((r) => r.toolCalls), ...(follow.toolCalls ?? [])],
            usages: [...results.map((r) => r.usage), ...(follow.usages ?? []), ...(await routineUsages())],
            files, egress: await d.fetch.since(egressMark), writes, routines, job: follow.job,
            notices: await d.rows.noticeTexts(startMs),
          }
        },
        async reset() {
          // Every step runs even when one before it throws; each is read back; any failure stops the run.
          const failed: unknown[] = []
          const step = async (f: () => Promise<unknown>) => { try { await f() } catch (e) { failed.push(e) } }
          await step(async () => {
            const errors = await deleteRoutines(d.rows, admin, startMs, deletedRoutines)
            if (errors.length) throw new Error(errors.join('; '))
            const left = (await d.rows.routines(startMs)).filter((r) => r.live)
            if (left.length) throw new Error(`${left.length} routines of the repeat are still live after the delete`)
          })
          for (const m of made) {
            await step(async () => {
              await connections().remove(m.id)
              // Only a real 404 is gone; any other answer leaves it unknown, and the run stops.
              const gone = await connections().snapshot(m.id).then(() => false, (e: unknown) => {
                if (notFound(e)) return true
                throw e
              })
              if (!gone) throw new Error(`the connection ${m.id} is still there after its removal`)
            })
          }
          // The product session's reset (turns, jobs and sends ended, memory cleared, the write state cleared and read
          // back, the web tools put back), then Slack left.
          await step(() => inj.reset())
          for (const f of leaveFix) await step(f)
          for (const f of restoreLimits) await step(f)
          if (failed.length === 1) throw failed[0]
          if (failed.length > 1) throw new AggregateError(failed, 'the repeat\'s cleanup failed in more than one step')
        },
      }
    },
    async close() {
      const failed: unknown[] = []
      if (oldModel !== undefined && doors) {
        try { await restoreDefaultModel(doors.sql, doors.memory, oldModel) } catch (e) { failed.push(e) }
      }
      try { await injection.close?.() } catch (e) { failed.push(e) }
      if (failed.length === 1) throw failed[0]
      if (failed.length > 1) throw new AggregateError(failed, 'the target\'s close failed in more than one step')
    },
  }
}
