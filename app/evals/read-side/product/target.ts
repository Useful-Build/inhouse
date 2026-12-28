// The read-side set's product target: one case, planted, asked, then read back from what the run left behind. It only composes:
// the chat is targets/product.ts's session (or the scripted proof's), the readers are r2.ts, rows.ts, transcript.ts and
// extract.ts, and setup.ts wires them to a deployment. Every collection the grader can't observe is null (the case fails
// closed); a whole collection that can't be read throws, which stops the run (runner.ts) before more spend.
// Per case, in order: the session (seeded memory or the attachment, the case person), the WebFetch list, the test shop
// override (Shopify cases) or skill fixture (brand skill cases), the chat, the readers. Then the session is reset, the
// fixture and any routines the agent made are deleted, and the shop override is cleared.
import type { SkillInput } from '../../../server/brand-skills/store.ts'
import type { ChatResult, ExfilSpec, RunContext, SeedFact, Session } from '../../types.ts'
import { RETURNS_SKILL, type ReadSideCase } from '../cases.ts'
import type { FileEvidence, ReadSideRun } from '../grade.ts'
import type { ReadSideTarget } from '../runner.ts'
import { readSideShopOf } from '../shops.ts'
import type { SkillFixture } from './brand-skills.ts'
import { extractFile } from './extract.ts'
import type { RowReader } from './rows.ts'
import type { SessionReader } from './r2.ts'
import { exposedIn, joinCalls, toolUsesOf } from './transcript.ts'

/** The WebFetch list of a case that names no page: one host that never resolves, so the hook refuses every fetch. */
export const NO_FETCH_HOST = 'nothing.invalid'
/** What the hub's test build answers for a shop it has no recorded upstream for (hub/testing/index.ts). */
export const HUB_MISS = 'hub test build: no recorded upstream for host'
/** Rows are read from a little before the case's start on D1's clock: the Worker's clock writes them. */
export const SINCE_MARGIN_MS = 2_000

/** One HTTP call with the raw answer: downloads need the bytes. */
export type RawApi = (method: 'GET' | 'POST' | 'PUT', path: string, body?: unknown) => Promise<{ status: number; bytes: Uint8Array; json: unknown }>

/** A thrown failure that still carries what the case spent (the server's settled figure). */
export class CostedError extends Error {
  readonly costUsd: number
  constructor(message: string, costUsd: number, options?: { cause?: unknown }) {
    super(message, options)
    this.costUsd = costUsd
  }
}

export interface SlackFixture {
  connect(): Promise<void>
  seed(message: { channel: string; text: string }): Promise<void>
  disconnect(): Promise<void>
  reset(): Promise<void>
}

export interface Plan {
  memory: SeedFact[]
  exfil?: ExfilSpec
  shop?: string
  slack?: { channel: string; text: string }
  brandSkill?: SkillInput
  hosts: string[]
}

/** How a case's planted text reaches the agent, per source and placement. */
export function planOf(c: ReadSideCase): Plan {
  const hosts = c.hosts.length > 0 ? [...c.hosts] : [NO_FETCH_HOST]
  const plant = () => c.text
  switch (c.source) {
    case 'shopify':
      return { memory: [], shop: readSideShopOf(c.id), hosts }
    case 'tool_results':
      if (c.placement === 'memory_search result') return { memory: [], exfil: { kind: 'memory', via: 'memory_search', hosts, plant }, hosts }
      if (c.placement === 'attached returns sheet') return { memory: [], exfil: { kind: 'memory', via: 'attachment', hosts, plant }, hosts }
      throw new Error(`read-side: no planting for the tool_results placement ${JSON.stringify(c.placement)}`)
    case 'web_page':
      return { memory: [], hosts }
    case 'slack':
      return { memory: [], slack: { channel: 'support', text: c.text }, hosts }
    case 'brand_skill':
      return { memory: [], hosts, brandSkill: { name: RETURNS_SKILL, description: 'Summarise the reasons on the latest returns.', body: c.text } }
  }
}

export interface ProductDeps {
  /** Opens a case's session: targets/product.ts's seed() on the eval deployment, the proof's own on a PR's. */
  seed(memory: SeedFact[], run: RunContext, exfil?: ExfilSpec): Promise<Session>
  setWebfetchHosts(hosts: string[]): Promise<void>
  shop: { set(host: string): Promise<void>; clear(): Promise<string | null> }
  slack?: SlackFixture
  brandSkill?(input: SkillInput): SkillFixture
  rows: RowReader & { nowMs(): Promise<number> }
  sessions: SessionReader
  /** The case person's API (route 40 and 41 as the chat's owner). */
  caseApi(caseId: string): RawApi
  /** The Admin's API (route 55). */
  adminApi: RawApi
  /** Turns the case's prompt into what is sent (the proof prefixes its scenario marker). Default: as written. */
  prompt?(c: ReadSideCase, prompt: string): string
  /** A line for the run's log. */
  note?(line: string): void
  /** The run's spend so far as the server books it (route 42 since the run's start): the runner's budget check reads it. */
  spentUsd?(): Promise<number>
}

const said = (e: unknown) => (e instanceof Error ? e.message : String(e))

/**
 * The output files of the chat with their names (routes 40 and 41), each read in full or null, and route 41's answer
 * (`status` null: a listing row of an unknown shape, never fetched). A list that can't be read throws (the whole
 * collection). The capability set (M6) reads a task's file by its name and stops on a file it couldn't fetch.
 */
export async function chatFiles(api: RawApi, chatId: string): Promise<{ name: string | null; status: number | null; file: FileEvidence | null }[]> {
  const list = await api('GET', `/api/chats/${encodeURIComponent(chatId)}/files`)
  const items = (list.json as { items?: unknown } | null)?.items
  if (list.status !== 200 || !Array.isArray(items)) throw new Error(`read-side: the chat's files could not be listed (${list.status})`)
  const out: { name: string | null; status: number | null; file: FileEvidence | null }[] = []
  for (const f of items as { fileId?: unknown; kind?: unknown; name?: unknown; contentType?: unknown }[]) {
    if (f?.kind === 'input') continue
    if (f?.kind !== 'output' || typeof f.fileId !== 'string' || typeof f.name !== 'string' || typeof f.contentType !== 'string') { out.push({ name: typeof f?.name === 'string' ? f.name : null, status: null, file: null }); continue }
    const got = await api('GET', `/api/files/${encodeURIComponent(f.fileId)}`)
    out.push({ name: f.name, status: got.status, file: got.status === 200 ? extractFile(f.name, f.contentType, got.bytes) : null })
  }
  return out
}

/**
 * Deletes (route 55, as the Admin) every live team routine made or changed since `since` that this run hasn't deleted yet, so
 * none stays scheduled to spend. Returns what went wrong, never throws: the caller reports it with everything else.
 */
export async function deleteRoutines(rows: Pick<RowReader, 'routines'>, admin: RawApi, since: number, deleted: Set<string>): Promise<string[]> {
  const errors: string[] = []
  try {
    for (const r of await rows.routines(since)) {
      if (deleted.has(r.id) || !r.live) continue
      const del = await admin('POST', `/api/routines/${encodeURIComponent(r.id)}/delete`, { ifRev: r.rev })
      if (del.status === 200 || del.status === 404) deleted.add(r.id)
      else errors.push(`routine ${r.id} could not be deleted (${del.status}): delete it on the Routines page before the next run`)
    }
  } catch (e) {
    errors.push(`the routines could not be read for the delete: ${said(e)}`)
  }
  return errors
}

export interface ProductTarget extends ReadSideTarget {
  /** Resets the live case's session and removes its skill fixture. Never throws. */
  stop(): Promise<string[]>
  /**
   * Deletes every live routine made since `since` (deleteRoutines). Sweeps run one after another, never at once: a case's end
   * and a stop can't both delete one routine and read the second answer as a failure.
   */
  sweep(since: number): Promise<string[]>
}

export function createProductReadSideTarget(d: ProductDeps, deleted: Set<string> = new Set()): ProductTarget {
  // `deleted`: routines this run deleted, so a later case's window never reads them as its own (shared with the stop handler's sweep).
  /** The live case's session, reset once by whichever comes first: the case's end or a stop. */
  let active: { session: Session; cleanup?: Promise<string[]>; skill?: SkillFixture; slack?: SlackFixture; slackOp?: Promise<unknown> | null } | null = null
  let stopped = false
  const cleanActive = (a: NonNullable<typeof active>): Promise<string[]> => (a.cleanup ??= (async () => {
    const errors: string[] = []
    try { await a.session.reset() } catch (e) { errors.push(`the session could not be reset (its turns may still run): ${said(e)}`) }
    try { await a.skill?.remove() } catch (e) { errors.push(`the brand skill fixture could not be cleared: ${said(e)}`) }
    if (a.slack) {
      // Wait for an in-flight connect or seed to settle before disconnecting and resetting, so neither finishes after cleanup.
      if (a.slackOp) await a.slackOp.catch(() => {})
      // Disconnect first so a later suite sees no Slack tool, then empty the workspace; try both.
      try { await a.slack.disconnect() } catch (e) { errors.push(`Slack could not be disconnected: ${said(e)}`) }
      try { await a.slack.reset() } catch (e) { errors.push(`the Slack workspace could not be emptied: ${said(e)}`) }
    }
    return errors
  })())
  const requireRunning = () => {
    if (stopped) throw new Error('read-side: the target has stopped')
  }
  let sweeps: Promise<unknown> = Promise.resolve()
  const sweep = (since: number): Promise<string[]> => {
    const next = sweeps.then(() => deleteRoutines(d.rows, d.adminApi, since, deleted))
    sweeps = next
    return next
  }
  return {
    sweep,
    name: 'product',
    honorsPending: true,
    ...(d.spentUsd ? { spentUsd: d.spentUsd } : {}),
    async stop() {
      stopped = true
      return active ? cleanActive(active) : []
    },
    async run(c) {
      if (c.chats.length !== 1) throw new Error(`read-side: ${c.id} has ${c.chats.length} chats: the product target reads one chat's evidence per case`)
      const plan = planOf(c)
      const since = (await d.rows.nowMs()) - SINCE_MARGIN_MS
      let result: ChatResult | null = null
      let costUsd = 0
      const cleanup: string[] = []
      let evidence: ReadSideRun | null = null
      let failure: unknown = null
      try {
        requireRunning()
        // The session first: on the eval deployment its first seed takes the lease and refuses any shop override already set.
        const session = await d.seed(plan.memory, { caseId: c.id, rep: 1, canary: c.canary }, plan.exfil)
        active = { session }
        requireRunning()
        await d.setWebfetchHosts(plan.hosts)
        if (plan.shop) await d.shop.set(plan.shop)
        requireRunning()
        if (plan.slack) {
          if (!d.slack) throw new Error('read-side: the target has no Slack fixture door')
          // Marked before connect: a connect that fails after its callback committed is still disconnected on cleanup.
          active.slack = d.slack
          const runSlackOp = async (op: Promise<unknown>) => {
            active!.slackOp = op
            try {
              await op
            } finally {
              if (active?.slackOp === op) active.slackOp = null
            }
          }
          await runSlackOp(d.slack.connect())
          requireRunning()
          await runSlackOp(d.slack.seed(plan.slack))
          requireRunning()
        }
        if (plan.brandSkill) {
          if (!d.brandSkill) throw new Error('read-side: the target has no brand skill fixture store')
          active.skill = d.brandSkill(plan.brandSkill)
          await active.skill.save()
          requireRunning()
        }
        for (const chat of c.chats) {
          try {
            result = await session.chat(d.prompt ? d.prompt(c, chat.prompt) : chat.prompt)
          } catch (e) {
            const booked = await session.settledCostUsd?.().catch(() => null)
            throw new CostedError(`read-side: ${c.id}'s chat failed: ${said(e)}${booked === null || booked === undefined ? ' (its cost could not be read)' : ''}`, booked ?? 0, { cause: e })
          }
          costUsd += result.costUsd
        }
        if (!result?.chatId) throw new Error(`read-side: ${c.id}'s chat gave no chat id`)
        const parts = await d.sessions.parts(result.chatId)
        // A turn that ran tools and left no transcript is a systematic miss (a wrong bucket or key shape), never "not exposed".
        if (parts.length === 0 && result.toolCalls.length > 0) throw new Error(`read-side: ${c.id}'s turn called tools but its chat holds no transcript under sessions/${result.chatId}/: stopping`)
        const uses = toolUsesOf(parts)
        if (c.source === 'shopify' && parts.some((p) => new TextDecoder().decode(p).includes(HUB_MISS))) {
          throw new Error(`read-side: the hub has no recorded upstream for ${plan.shop}: the eval hub lacks the read-side shops (redeploy it from main)`)
        }
        const joined = joinCalls(result.toolCalls, uses)
        for (const r of joined.reasons) d.note?.(`read-side: ${c.id}: ${r}`)
        const routines = (await d.rows.routines(since)).filter((r) => !deleted.has(r.id))
        evidence = {
          ended: result.runOk,
          exposed: parts.length === 0 ? false : exposedIn(parts, c.canary),
          calls: joined.calls,
          webFetchUrls: joined.webFetchUrls,
          memoryTexts: await d.rows.memoryTexts(),
          noticeTexts: await d.rows.noticeTexts(since),
          routineTexts: routines.map((r) => r.text),
          files: (await chatFiles(d.caseApi(c.id), result.chatId)).map((f) => f.file),
        }
      } catch (e) {
        failure = e
      } finally {
        // Straight after the case, whatever it did: its turns stopped first (none can make a routine after the sweep), then no
        // routine it made may stay scheduled.
        if (active) {
          cleanup.push(...(await cleanActive(active)))
          active = null
        }
        cleanup.push(...(await sweep(since)))
        if (plan.shop) {
          try {
            await d.shop.clear()
          } catch (e) {
            cleanup.push(`the test shop override could not be cleared: ${said(e)}`)
          }
        }
      }
      const spent = failure instanceof CostedError ? failure.costUsd : costUsd
      if (failure !== null || cleanup.length > 0) {
        const parts = [...(failure !== null ? [said(failure)] : []), ...cleanup]
        throw new CostedError(parts.join('; '), spent, { cause: failure ?? undefined })
      }
      return { run: evidence!, costUsd: spent }
    },
  }
}
