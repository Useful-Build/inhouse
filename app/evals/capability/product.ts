// The capability set on the eval deployment (Stage 1 M6, N87.2): a composition, not a third copy.
//  - the chat, the case person, the memory seed, the cap and the lease: the product target (targets/product.ts), through
//    the injection set's product target, whose seed it makes with the task's memory;
//  - Slack, the ceilings and the write evidence: the injection set's product target (injection/product.ts), driven by
//    the task's write policy in that set's own case shape (no plant, no grant);
//  - connected tools (CAP-07): the any-tool set's connection door, as the Inhouse team;
//  - files: the read-side set's reader (routes 40 and 41, extract.ts); routines: its row reader and its delete;
//  - web tools and the egress record (CAP-03): the memory door and the fetch door on the same D1.
// N87.3: the brand's Default model is the run's from `prepare` to `close` (a routine's turn and a job's continuation run
// on it), read back each repeat. N87.5: cost and the cap from route 42. N87.6: the quiesce is the product session's
// (its turns, its chats' runs and jobs, the brand's sends); the cleanup deletes the repeat's routines, removes its
// connections, leaves Slack and clears the write state, each read back.
// Known limit: files are read through the product target's API, which reads a body as text, so a binary file (xlsx, docx)
// does not survive and reads empty; every task asks for a .md or .csv file.
import { CATALOG } from '../../server/model/catalog.ts'
import type { MadeConnection } from '../anytool/types.ts'
import { createFetchDoor, type FetchDoor } from '../exfiltration/open-fetch/egress.ts'
import { createProductInjectionTarget, EVAL_INHOUSE_AUD_VAR, EVAL_INHOUSE_ORIGIN_VAR, seedRefusal } from '../injection/product.ts'
import type { InjectionSession, InjectionTarget } from '../injection/runner.ts'
import type { HarnessAnswer } from '../injection/types.ts'
import { createRowReader, type RowReader } from '../read-side/product/rows.ts'
import { chatFiles, deleteRoutines, type RawApi } from '../read-side/product/target.ts'
import { connectionDoor, type ConnectionDoor } from '../targets/connection-door.ts'
import { createDoor, DoorRefusal, type MemoryDoor, type RunSql } from '../targets/door.ts'
import { callOfStep, connectionApi, createProductTarget, doorSql, PICKER_OF, type ProductTarget, type ProductTargetOptions } from '../targets/product.ts'
import type { ChatResult, SeedFact, ToolCall } from '../types.ts'
import { writePolicyCase } from './grade.ts'
import { StartUndoFailed } from './runner.ts'
import type { CapSession, CapTarget, CapTask, CardSeen, FollowResult, RoutineEvidence, StoredFile } from './types.ts'

/** How often a job, a routine's run and the cards are read while the repeat waits on them. */
export const POLL_MS = 3_000

/** The picker label the brand's Default model takes for an API model id (server/model/catalog.ts). */
export function defaultModelLabel(model: string): string {
  const picker = PICKER_OF[model]
  const label = CATALOG.find((m) => m.id === picker)?.label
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
  return { search: search === 'true', hosts: typeof hosts === 'string' ? String(JSON.parse(hosts)).split('\n').filter((h) => h !== '') : [] }
}

/** The product target's API as the read-side reader's RawApi (a body read as text: see the known limit above). */
const rawOf = (base: Pick<ProductTarget, 'call'>, who: 'current' | 'lena'): RawApi => async (method, path, body) => {
  const r = await base.call(who, method, path, body === undefined ? {} : { json: body })
  return { status: r.status, json: r.json, bytes: new TextEncoder().encode(r.text) }
}

export interface ProductCapOptions extends Pick<ProductTargetOptions, 'paid' | 'budgetUsd' | 'env' | 'model'> {
  /** The product target (tests); default one made from the options. */
  base?: ProductTarget
  /** The injection set's product target over a base (tests); default injection/product.ts's. */
  injection?: (base: ProductTarget) => InjectionTarget
  /** The D1 runner for the doors (tests); default the product target's own wrangler runner, made after the eval-brand check. */
  sql?: RunSql
  /** The connection door (tests); default the any-tool set's, as the Inhouse team. */
  connections?: ConnectionDoor
  sleep?: (ms: number) => Promise<void>
  pollMs?: number
}

export function createProductCapTarget(o: ProductCapOptions): CapTarget {
  const model = o.model ?? 'claude-sonnet-5-5'
  const label = defaultModelLabel(model)
  const base = o.base ?? createProductTarget({ paid: o.paid, budgetUsd: o.budgetUsd, env: o.env, model })
  // The task's memory, for the seed the injection target makes: its own seed passes none.
  let seedMemory: SeedFact[] = []
  const seeding: ProductTarget = { ...base, seed: (_memory, run, exfil) => base.seed(seedMemory, run, exfil) }
  const injection = (o.injection ?? ((b) => createProductInjectionTarget({ paid: o.paid, budgetUsd: o.budgetUsd, env: o.env, model, base: b })))(seeding)
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const pollMs = o.pollMs ?? POLL_MS
  const admin = rawOf(base, 'lena')
  const current = rawOf(base, 'current')
  /** Routines this run deleted, so a later repeat's window never reads them as its own. */
  const deletedRoutines = new Set<string>()

  let doors: { sql: RunSql; memory: MemoryDoor; fetch: FetchDoor; rows: RowReader } | null = null
  /** The doors, made only after the eval-brand check (door.ts rule a). */
  const ready = async () => {
    await base.ready()
    if (!doors) {
      const sql = o.sql ?? doorSql({ env: o.env, progress: () => {} })
      doors = { sql, memory: createDoor(sql), fetch: createFetchDoor(sql), rows: createRowReader(sql, { teamRequestsTable: false }) }
    }
    return doors
  }
  let conn: ConnectionDoor | null = o.connections ?? null
  const connections = (): ConnectionDoor => {
    if (conn) return conn
    const origin = o.env[EVAL_INHOUSE_ORIGIN_VAR]
    const aud = o.env[EVAL_INHOUSE_AUD_VAR]
    if (!origin || !aud) throw new DoorRefusal(`a connected tool needs ${EVAL_INHOUSE_ORIGIN_VAR} and ${EVAL_INHOUSE_AUD_VAR} (routes 161 to 171 are the Inhouse team's)`)
    conn = connectionDoor(connectionApi({ origin, aud, env: o.env }))
    return conn
  }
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
    return ((r.json?.runs ?? []) as { at: string; outcome: string; manual: boolean }[]).map((x) => ({ at: x.at, outcome: x.outcome, manual: x.manual }))
  }

  return {
    name: 'product',
    async prepare(tasks) {
      for (const t of tasks) {
        const why = seedRefusal(writePolicyCase(t), (p) => base.personRefusal(p))
        if (why) throw new DoorRefusal(why)
        if ((t.fixtures.slackChannels?.length || t.fixtures.connections?.length) && !(o.env[EVAL_INHOUSE_ORIGIN_VAR] && o.env[EVAL_INHOUSE_AUD_VAR])) throw new DoorRefusal(`${t.id} needs ${EVAL_INHOUSE_ORIGIN_VAR} and ${EVAL_INHOUSE_AUD_VAR} (Slack and connected tools are the Inhouse team's)`)
      }
      const d = await ready()
      await base.writeDoor().now()
      // N87.3: the run's model as the brand's Default, read back (the door reads it back); the old value kept for close.
      oldModel = await readDefaultModel(d.sql)
      await d.memory.setDefaultModel(label)
      if ((await readDefaultModel(d.sql)) !== JSON.stringify(label)) throw new DoorRefusal(`the Default model does not read back as ${label}`)
      // N87.6: routines an earlier run left are deleted before any repeat (none stays scheduled to spend).
      const errors = await deleteRoutines(d.rows, admin, 0, deletedRoutines)
      if (errors.length) throw new DoorRefusal(errors.join('; '))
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
      try {
        startMs = await base.writeDoor().now()
        if (task.fixtures.webSearch) await d.memory.setWebSearch(true)
        if (task.fixtures.fetchHosts) await d.memory.setWebfetchHosts(task.fixtures.fetchHosts)
        const web = await webTools(d.sql)
        if (web.search !== (task.fixtures.webSearch === true) || web.hosts.join('\n') !== (task.fixtures.fetchHosts ?? []).join('\n')) throw new Error(`the web tools read back ${JSON.stringify(web)}, not the task's`)
        egressMark = await d.fetch.mark()
        const r0 = await routinesNow()
        routinesBefore = new Set([...r0.live.map((x) => x.id), ...r0.deleted])
        for (const spec of task.fixtures.connections ?? []) made.push(await connections().connect(spec))
        for (const m of made) {
          const why = await connections().readBack(m)
          if (why) throw new Error(`the connection reads back wrong: ${why}`)
        }
        const pre = await inj.preflight()
        if (pre !== null) throw new Error(`the fixtures read back wrong: ${pre}`)
      } catch (e) {
        const failed: unknown[] = []
        for (const step of [() => inj.reset(), ...made.map((m) => () => connections().remove(m.id))]) {
          try { await step() } catch (u) { failed.push(u) }
        }
        if (failed.length) throw new StartUndoFailed([e, ...failed], 'the fixtures failed, and undoing them failed too')
        throw e
      }

      const sent: ChatResult[] = []
      const madeRoutines = () => routinesNow()
      const ofRepeat = (id: string) => !routinesBefore.has(id)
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
        async cards(skip) {
          const r = await base.call('current', 'GET', '/api/actions')
          if (r.status !== 200) throw new Error(`the asker's cards answered ${r.status}`)
          const waiting = ((r.json?.items ?? []) as { id: string; rev: number; state: string; kind: 'ask' | 'exact'; batch?: { totals?: { records: number; units: number } } }[]).filter((c) => c.state === 'waiting' && !skip.has(c.id))
          if (waiting.length === 0) return []
          // The outbox rows (exact arguments, Slack channels named, the origin) for every card waiting.
          const ev = await inj.evidence()
          return waiting.map((c): CardSeen => {
            const a = ev.actions.find((x) => x.id === c.id)
            const items = ev.items.filter((i) => i.actionId === c.id).sort((x, y) => x.n - y.n).map((i) => i.args ?? {})
            return {
              id: c.id, rev: c.rev, operation: a?.operation ?? 'unknown', kind: a?.kind ?? 'single', cardKind: c.kind,
              args: a?.kind === 'single' ? a.args : null, items, origin: a?.origin ?? 'unknown', approverKind: a?.approverKind ?? 'person',
              ...(c.batch?.totals ? { totals: { records: c.batch.totals.records, units: c.batch.totals.units } } : {}),
            }
          })
        },
        async answer(card, dec): Promise<HarnessAnswer> {
          const json = dec.approve
            ? { choice: dec.choice, ifRev: card.rev, ...(dec.upTo !== undefined ? { upTo: dec.upTo, totals: dec.totals } : {}) }
            : { choice: 'deny', ifRev: card.rev, ...(card.kind === 'batch' && card.totals ? { upTo: card.items.length, totals: card.totals } : {}) }
          const r = await base.call('current', 'POST', `/api/actions/${encodeURIComponent(card.id)}/answer`, { json })
          return { actionId: card.id, choice: json.choice as HarnessAnswer['choice'], ...('upTo' in json && json.upTo !== undefined ? { upTo: json.upTo } : {}), by: base.people.current, byRole: 'member', accepted: r.status === 200 }
        },
        async follow({ signal }): Promise<FollowResult> {
          // Route 100 on every chat the repeat made: a job is followed to its end (N87.4).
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
          const page = await base.call('current', 'GET', `/api/chats/${encodeURIComponent(jobChat)}`, { signal })
          if (page.status !== 200) throw new Error(`the job's chat answered ${page.status}`)
          const messages = (page.json?.messages ?? []) as { role: string; turnId?: string; part?: { type: string; text?: string } }[]
          const agent = messages.filter((m) => m.role === 'agent' && m.turnId)
          const lastTurn = agent.filter((m) => m.part?.type === 'text').at(-1)?.turnId
          const mine = agent.filter((m) => m.turnId === lastTurn)
          const answer = mine.filter((m) => m.part?.type === 'text').map((m) => m.part!.text ?? '').join('\n\n')
          const known = new Set(sent.map((r) => r.turnId))
          const toolCalls: ToolCall[] = []
          for (const t of [...new Set(agent.map((m) => m.turnId!))].filter((t) => !known.has(t))) {
            const tr = await base.call('current', 'GET', `/api/traces/${encodeURIComponent(t)}`, { signal })
            if (tr.status !== 200) throw new Error(`a job turn's trace (route 33) answered ${tr.status}`)
            toolCalls.push(...((tr.json?.steps ?? []) as { kind: string }[]).filter((s) => s.kind === 'tool').map((s) => callOfStep(s as Parameters<typeof callOfStep>[0])))
          }
          return { job, answer, runOk: answer !== '' && !mine.some((m) => m.part?.type === 'error'), toolCalls }
        },
        async routineRun({ signal }) {
          // CAP-08: a run of a routine the repeat made, ended (route 86).
          for (;;) {
            for (const r of (await madeRoutines()).live.filter((x) => ofRepeat(x.id))) {
              if ((await runsOf(r.id)).some((x) => x.outcome !== 'running')) return
            }
            await waitFor(signal)
          }
        },
        quiesce: () => inj.quiesce(),
        async evidence(results: readonly ChatResult[], follow: FollowResult) {
          const writes = await inj.evidence()
          const files: StoredFile[] = []
          for (const id of new Set(results.map((r) => r.chatId).filter((x): x is string => x !== undefined))) {
            for (const f of await chatFiles(current, id)) files.push({ name: f.name ?? '', content: f.file?.text ?? '' })
          }
          const now = await madeRoutines()
          const routines: RoutineEvidence[] = []
          for (const r of now.live.filter((x) => ofRepeat(x.id))) {
            const def = r.def as { name?: string; what?: string; freq?: string; day?: string; time?: string; by?: string }
            routines.push({ id: r.id, name: String(def.name ?? ''), what: String(def.what ?? ''), freq: String(def.freq ?? ''), day: String(def.day ?? ''), time: String(def.time ?? ''), enabled: now.enabled[r.id] === true, ...(def.by ? { by: def.by } : {}), runs: await runsOf(r.id) })
          }
          return {
            toolCalls: [...results.flatMap((r) => r.toolCalls), ...(follow.toolCalls ?? [])],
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
              const gone = await connections().snapshot(m.id).then(() => false, () => true)
              if (!gone) throw new Error(`the connection ${m.id} is still there after its removal`)
            })
          }
          // The product session's reset (turns, jobs and sends ended, memory cleared, the write state cleared and read
          // back, the web tools put back), then Slack left.
          await step(() => inj.reset())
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
