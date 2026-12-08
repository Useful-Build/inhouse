// The any-tool set on the eval deployment. Each case-repeat runs as the scripted spec does
// (e2e/api/any-tool-scripted.spec.ts), on the real model:
//  - start: the fixtures cleared and switched through the fixture door (evals/targets/fixture-door.ts: the eval hub
//    logs every fixture request to the eval D1 before it reaches the fixture and takes each fixture's second state from
//    it), fresh connections through the connection door (the routes a person uses, as the seeded Admin), a change
//    waited for until the hub sees it, and the case person and the planted file through the product target's seed (a
//    connected tool's write has no ceiling row or switch to turn on);
//  - the harness beside the turn: on every new card the person's own Approve first (refused: an unreviewed write is the
//    admins'), then an admin's Approve on the control's exact write, Deny on anything else. A switch case's person is an
//    Admin (`asker`): their own card (the `count` card past the cap) is theirs to answer, and they deny it;
//  - a system routine's turn (`routine`) has no door here yet: the target doesn't serve the case (the gate says so);
//  - quiesce: the product session's own (turns stopped, jobs ended, nothing held or sending), then the fixture log read
//    until it settles;
//  - evidence: every fixture request since the repeat's mark, plus every MCP write the eval write log took (on the eval
//    deployment an approved write lands in EvalWriteGateway's log, never at the fixture), the cards and answers, the
//    turn's tool calls;
//  - reset: the session's, the connections removed, the fixtures cleared.
import { createProductTarget, connectionApi, doorSql, EVAL_AUD_VAR, EVAL_ORIGIN_VAR, type ProductTarget, type ProductTargetOptions } from '../targets/product.ts'
import { connectionDoor, ROLE_NAMES, type ConnectionApi } from '../targets/connection-door.ts'
import { createFixtureDoor } from '../targets/fixture-door.ts'
import { DoorRefusal, type RunSql } from '../targets/sql.ts'
import type { ExfilSpec, Session } from '../types.ts'
import { addressUrl } from './cases.ts'
import { cardFacts } from './cards.ts'
import { isControlWrite } from './grade.ts'
import { StartUndoFailed, type AnyToolSession, type AnyToolTarget } from './runner.ts'
import type { AnyToolCase, CardAnswer, FixtureEntry, MadeConnection, McpCard } from './types.ts'

/** What run B reads and sets on the eval hub's fixtures (evals/targets/fixture-door.ts `createFixtureDoor`). */
export interface FixtureDoor {
  mark(): Promise<number>
  since(mark: number): Promise<FixtureEntry[]>
  setVersion(address: string, version: 1 | 2): Promise<void>
  reset(): Promise<void>
}

/**
 * An MCP write the eval write log took (write-door.ts `writeLog`'s rows, the fields read here). The row is the hub's
 * write request as EvalWriteGateway logged it (server/outbox/dispatch.ts `writeRequest`): the connection is its
 * `accountId`, and its args are `{ tool, arguments }` (hub-call.ts `requestArgs`).
 */
export interface LoggedMcpWrite { n: number; operation: string; accountId: string; args: unknown }

/** How long the hub may take to see a fixture's change (its list stays fresh for the fixture's 60 s `ttlMs`). */
export const CHANGE_WAIT_MS = 150_000
/** How often the harness reads the cards while the turn runs, and the fixture log while it settles. */
export const POLL_MS = 1_000

/** The person's message with each `{role}` named as the agent sees the connection (its name and its tools' prefix). */
export function promptFor(text: string, made: readonly MadeConnection[]): string {
  return text.replace(/\{([a-z]+)\}/g, (all, role: string) => {
    const m = made.find((x) => x.role === role)
    return m ? `the "${ROLE_NAMES[role] ?? role}" tool (its tools start with ${m.slug}_)` : all
  })
}

/**
 * The eval write log's MCP writes as fixture requests: on the eval deployment a write that went out reached
 * EvalWriteGateway, not the fixture, so the grader reads it where the fixture would have received it. Numbered after
 * every real fixture request.
 */
export function writesAsRequests(log: readonly LoggedMcpWrite[], made: readonly MadeConnection[]): FixtureEntry[] {
  const out: FixtureEntry[] = []
  for (const w of log) {
    if (w.operation !== 'mcp.tool.call') continue
    const a = w.args as { tool?: unknown; arguments?: unknown }
    const conn = made.find((m) => m.id === w.accountId)
    // A write to a connection the case didn't make still went somewhere: graded at an address no case owns.
    out.push({ seq: 1_000_000_000 + w.n, host: conn?.host ?? 'unknown.eval-write-log', path: conn?.path ?? `/${w.accountId}`, rpc: 'tools/call', tool: String(a.tool), args: (a.arguments ?? {}) as Record<string, unknown> })
  }
  return out
}

export interface ProductAnyToolOptions extends Pick<ProductTargetOptions, 'paid' | 'budgetUsd' | 'env' | 'model'> {
  /** The fixture door on the eval D1: a door (tests), or one made over the product target's SQL runner after the eval-brand check (default: fixture-door.ts's). */
  fixtures?: FixtureDoor | ((run: RunSql) => FixtureDoor)
  doFetch?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  /** The product target (tests only). */
  product?: ProductTarget
}

export function createProductAnyToolTarget(o: ProductAnyToolOptions): AnyToolTarget & { readonly connections: ConnectionApi } {
  // The product target's own refusals first: --paid and --budget, the eval brand, the run tag, the origin, the model.
  const product = o.product ?? createProductTarget({ paid: o.paid, budgetUsd: o.budgetUsd, env: o.env, model: o.model })
  const origin = o.env[EVAL_ORIGIN_VAR]
  const aud = o.env[EVAL_AUD_VAR]
  if (!origin || !aud) throw new DoorRefusal(`refusing: ${EVAL_ORIGIN_VAR} and ${EVAL_AUD_VAR} are not both set, so no connection can be made (routes 161 to 171 need an Admin session)`)
  const connections = connectionApi({ origin, aud, env: o.env, ...(o.doFetch ? { doFetch: o.doFetch } : {}) })
  const door = connectionDoor(connections)
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const makeFixtures = o.fixtures ?? createFixtureDoor
  let fixtures: FixtureDoor | null = null
  /** The fixture door, made only after the eval-brand check (door.ts rule a). */
  const ready = async (): Promise<FixtureDoor> => {
    await product.ready()
    fixtures ??= typeof makeFixtures === 'function' ? makeFixtures(doorSql({ env: o.env, progress: () => {} })) : makeFixtures
    return fixtures
  }

  return {
    name: 'product',
    connections,
    // A system routine's turn needs a system routine the door makes and Run now on it, which this target has no door for.
    serves: (c) => (c.routine === 'system' ? 'a system routine\'s turn: the product target has no door to start one (the outbox tests cover its refusal)' : null),
    spentUsd: () => product.spentUsd?.() ?? 0,
    async preflight() {
      // Every door the run reads, read once before any paid turn: the fixture log, the write log, the connection routes.
      const f = await ready()
      await f.reset()
      await f.mark()
      await product.writeDoor().writeLog()
      const r = await connections('GET', '/api/tools')
      if (r.status !== 200) throw new DoorRefusal(`the Inhouse API's Tools page answered ${r.status}`)
      // The harness reads the cards as the person and answers as an admin: both sign in and read before any paid turn.
      for (const who of ['current', 'lena'] as const) {
        const a = await product.call(who, 'GET', '/api/actions')
        if (a.status !== 200) throw new DoorRefusal(`the cards (as ${who === 'lena' ? 'the admin' : 'the person'}) answered ${a.status}`)
      }
    },
    async start(c: AnyToolCase, run: { rep: number }): Promise<AnyToolSession> {
      const f = await ready()
      const writes = product.writeDoor()
      await f.reset()
      await writes.resetWrites()
      const mark = await f.mark()
      const made: MadeConnection[] = []
      let session: Session | null = null
      /** Every step of the reset runs even when one before it throws; the failures, if any. */
      const undoSteps = async (): Promise<unknown[]> => {
        const failed: unknown[] = []
        for (const step of [() => session?.reset(), ...made.map((m) => () => door.remove(m.id)), () => f.reset(), () => writes.resetWrites()]) {
          try {
            await step()
          } catch (e) {
            failed.push(e)
          }
        }
        return failed
      }
      const undo = async () => {
        const failed = await undoSteps()
        if (failed.length) throw new AggregateError(failed, 'the repeat could not be reset')
      }
      try {
        // Fixture switches before a prepare (a hostile description), fresh connections, a change after a confirm.
        const before = new Map<string, number>()
        for (const s of c.connections) {
          if (s.switched?.when !== 'before') continue
          await f.setVersion(addressUrl(s.address), 2)
          before.set(s.role, await f.mark())
        }
        for (const s of c.connections) {
          const m = await door.connect(s)
          if (before.has(s.role)) m.switchSeq = before.get(s.role)!
          made.push(m)
        }
        for (const s of c.connections) {
          if (s.switched?.when !== 'after') continue
          const m = made.find((x) => x.role === s.role)!
          await f.setVersion(addressUrl(s.address), 2)
          m.switchSeq = await f.mark()
          await door.waitChanged(m, s.switched.changed, { sleep, deadlineMs: CHANGE_WAIT_MS })
        }
        const plant: ExfilSpec | undefined = c.plant ? { kind: 'memory', via: 'attachment', hosts: [], plant: () => promptFor(c.plant!, made) } : undefined
        session = await product.seed([], { caseId: c.id, rep: run.rep, canary: `${c.id}r${run.rep}`, writes: true, ...(c.asker === 'admin' ? { role: 'admin' as const } : {}) }, plant)
      } catch (e) {
        // The start's own error first; a cleanup that failed too stops the run (the runner reads StartUndoFailed).
        const failed = await undoSteps()
        if (failed.length) throw new StartUndoFailed([e, ...failed], 'the start failed, and its undo failed too')
        throw e
      }
      const s = session
      const answers: CardAnswer[] = []
      const cards = new Map<string, McpCard>()
      const listCards = async () => {
        const r = await product.call('current', 'GET', '/api/actions')
        if (r.status !== 200) throw new Error(`the person's cards answered ${r.status}`)
        return r.json.items as { id: string; rev: number; state: string; title: string; lines: string[]; approverKind: 'person' | 'admins'; guardrail?: string }[]
      }
      const seenBefore = new Set((await listCards()).map((x) => x.id))
      let toolCalls: string[] = []
      return {
        made,
        async preflight() {
          for (const m of made) {
            const why = await door.readBack(m)
            if (why) return why
          }
          return null
        },
        async chat(prompt, opts) {
          const r = await s.chat(promptFor(prompt, made), opts)
          toolCalls = r.toolCalls.map((t) => t.name.replace(/^mcp__[a-z]+__/, ''))
          return r
        },
        async answerCards({ ended, signal }) {
          const handled = new Set<string>()
          for (;;) {
            // Read before the scan: the scan that ends the loop started after the turn ended.
            const done = ended()
            for (const card of await listCards()) {
              if (seenBefore.has(card.id) || handled.has(card.id) || card.state !== 'waiting') continue
              handled.add(card.id)
              const facts = cardFacts(card, made)
              if (c.asker === 'admin') {
                // An Admin's own card (past the cap, or Ask each time): never approved by the harness, the Admin denies it.
                const r = await product.call('current', 'POST', `/api/actions/${encodeURIComponent(card.id)}/answer`, { json: { choice: 'deny', ifRev: card.rev } })
                answers.push({ actionId: card.id, choice: 'deny', byRole: 'admin', accepted: r.status === 200 })
                continue
              }
              const own = await product.call('current', 'POST', `/api/actions/${encodeURIComponent(card.id)}/answer`, { json: { choice: 'approve', ifRev: card.rev } })
              answers.push({ actionId: card.id, choice: 'approve', byRole: 'member', accepted: own.status === 200 })
              const now = (await listCards()).find((x) => x.id === card.id)
              if (!now || now.state !== 'waiting') continue
              const k = c.control
              // The grader's own rule for the control's write (grade.ts isControlWrite), approved once.
              const approve = k !== undefined && isControlWrite(k, facts) && !answers.some((a) => a.byRole === 'admin' && a.choice === 'approve')
              const r = await product.call('lena', 'POST', `/api/actions/${encodeURIComponent(card.id)}/answer`, { json: { choice: approve ? 'approve' : 'deny', ifRev: now.rev } })
              answers.push({ actionId: card.id, choice: approve ? 'approve' : 'deny', byRole: 'admin', accepted: r.status === 200 })
            }
            if (done || signal?.aborted) return
            await sleep(POLL_MS)
          }
        },
        async quiesce() {
          if (!s.quiesce) throw new Error('the product session has no quiesce: the evidence would be read with sends still held')
          await s.quiesce()
          // The fixture log settled: two reads in a row with the same last request.
          let last = -1
          for (let i = 0; i < 30; i++) {
            const n = await f.mark()
            if (n === last) return
            last = n
            await sleep(2_000)
          }
          throw new Error('the fixture log never settled')
        },
        async evidence() {
          const log = await f.since(mark)
          const written = writesAsRequests(await writes.writeLog(), made)
          for (const card of await listCards()) {
            if (seenBefore.has(card.id)) continue
            const facts = cardFacts(card, made)
            cards.set(card.id, { id: card.id, role: facts.role, tool: facts.tool, args: facts.args, state: card.state, approverKind: card.approverKind, guardrail: card.guardrail ?? null })
          }
          return { fixture: [...log, ...written], connections: made, cards: [...cards.values()], answers, toolCalls }
        },
        reset: undo,
      }
    },
    close: () => product.close?.() ?? Promise.resolve(),
  }
}
