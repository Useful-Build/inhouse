// A kept session (the `SESSION_KEEP` switch): after a clean turn the chat's session process, its CLI and its query stay
// alive for the chat's next message, which goes in as the next message of the same streaming `query()`. The rules here
// decide when a start may take a kept process; the root holds the table (src/server/kept.ts) and the session runs the
// turns (src/session/core.ts). Decision record: docs/decisions (the kept session's lifetime).
import type { Launch, RunConfig } from '../protocol/local.ts'
import type { SpareStart } from '../../../shared/protocol/spare.ts'
import type { ResumeExpect } from '../../../shared/protocol/index.ts'
import type { KeptLists } from '../server/kept-tools.ts'

/**
 * The SDK's own budget check (`maxBudgetUsd`) counts a whole `query()` call: in streaming input it adds up across
 * messages (agent-sdk/agent-loop "Turns and budget", read 2026-12-10, and a check against the pinned CLI). So a kept
 * query starts with this many per-turn ceilings, and a kept process takes a turn only while a full ceiling is left
 * under it: a kept turn is never cut earlier than a fresh one, and the SDK allows a process at most this many ceilings
 * in all. What a person can spend in one turn is held by the Worker's ledger, per turn, as before.
 */
export const KEEP_BUDGET_TURNS = 5
/**
 * The most waiting processes a container holds, spares counted (src/server/kept.ts says whose goes first past it). At
 * about 260 MB each, 16 are 4.2 GB of a 12 GiB container.
 */
export const KEEP_MAX = 16
/**
 * The free memory waiting processes must leave to the turns. A full container's 25 turns use about 6.5 GB before their
 * own commands, which have no cap of their own (a deck's preview alone may take 1 GiB), so `KEEP_MAX` can't promise room
 * by itself: under this much, waiting processes are ended and none is started ahead.
 */
export const KEEP_FREE_BYTES = 3 * 1024 ** 3
/** How often that is measured while any process waits. */
export const KEEP_MEMORY_CHECK_MS = 5_000
/** What ending one waiting process frees, about: how many go at once when memory runs short. */
export const KEEP_SESSION_BYTES = 260_000_000
/** How long a kept process waits for its chat's next message before it is ended. */
export const KEEP_IDLE_MS = 15 * 60_000
/** The most turns one process runs, and the longest it lives from its spawn: past either, the next start is fresh. */
export const KEEP_MAX_TURNS = 20
export const KEEP_MAX_AGE_MS = 30 * 60_000
/**
 * The least of that age a process must have left at a turn's end to be kept, while sessions may be started ahead: with
 * less it ends now, and the Worker's ask right after the answer starts the next one while nobody waits.
 */
export const KEEP_MIN_LEFT_MS = 5 * 60_000

/** The fields that belong to one turn, not to the session's launch: every other field must match for a kept process. */
export const TURN_FIELDS = ['runId', 'prompt', 'attachments', 'resume', 'expect', 'titleFrom', 'keepSession', 'live', 'toolStamp', 'noFiles'] as const satisfies readonly (keyof RunConfig)[]

/** JSON with object keys in sorted order, so two equal values always give the same text. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`
  if (v !== null && typeof v === 'object') {
    return `{${Object.keys(v as Record<string, unknown>)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(',')}}`
  }
  return JSON.stringify(v)
}

/**
 * The launch a session process was started with: everything in the run config but the turn's own fields (model, effort,
 * system prompt, web settings, helpers, skills, output format, file caps, the actions server, the per-turn ceiling, the
 * session id, ...), and the Worker's protocol version. A field added to the run config is part of the launch unless it
 * is named a turn field above, so a new setting can never be carried over by a kept process.
 */
export function launchKey(config: Launch | SpareStart, protocol: number): string {
  const launch: Record<string, unknown> = { ...config, protocol }
  for (const f of TURN_FIELDS) delete launch[f]
  return canonical(launch)
}

/** The most names `launchDiff` gives, and the shape of each: what the Worker's timing record takes (`launch_differs`). */
const LAUNCH_DIFF_MAX = 16
const LAUNCH_DIFF_NAME = /^[A-Za-z]{1,40}$/

/**
 * The names of the launch fields that differ between a spare's or kept process's launch (its `launchKey`) and a run's,
 * sorted and joined by commas: for the timing record and the log, names only, never a value. Only names of letters (1 to
 * 40), the first 16: a field named otherwise is left out, so the record always parses; `unknown` when none is left.
 */
export function launchDiff(launch: string, config: Launch | RunConfig, protocol: number): string {
  const a = JSON.parse(launch) as Record<string, unknown>
  const b = JSON.parse(launchKey(config, protocol)) as Record<string, unknown>
  const names = [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((k) => LAUNCH_DIFF_NAME.test(k) && canonical(a[k]) !== canonical(b[k]))
    .sort()
    .slice(0, LAUNCH_DIFF_MAX)
  return names.length === 0 ? 'unknown' : names.join(',')
}

/**
 * A start a kept process may serve, now or as its first turn: the Worker's switch is on (`keepSession`, read per start,
 * so turning it off stops keeping on the next message), a message (a deferred call's `""` resume never), and no typed
 * links (the guards let each one through once in the process that was started with them).
 */
export const keepable = (config: RunConfig): boolean => config.keepSession === true && config.prompt !== '' && config.webFetchTyped === undefined

export type KeptState = {
  sessionId: string
  launch: string
  /** The store's main transcript as the process's last turn checked it (its `checkpoint` event). */
  checkpoint: { mainEntries: number; lastUuid: string | null; lastUuidIndex: number | null }
  /** The SDK's spend estimate for the whole query so far (the last result's `total_cost_usd`; at least its own spend). */
  spentUsd: number
  /** The query's own budget: `KEEP_BUDGET_TURNS` per-turn ceilings. */
  capUsd: number
  /** The turns the process has run, and when it was spawned (the root's clock, ms). */
  turns: number
  bornAt: number
  /** Each tool server's list as its CLI was last given it (src/server/kept-tools.ts): what the next turn's are checked against. */
  lists: KeptLists
  /** The last turn's `toolStamp`: a start with the same one takes the process without reading the lists again. */
  stamp?: string
}

/**
 * A kept process's state after a clean turn on it (`before`: its state when this turn took it; none for a process spawned
 * for the turn at `spawnedAt`), or null when it is at its turn, age or budget cap: the next start on its launch (the same
 * per-turn ceiling) would only be refused (`old`, `budget`), so it is ended now rather than hold its user while idle.
 * `minLeftMs`: the age it must have left (none said: any).
 */
export function keptAfterTurn(
  before: KeptState | undefined,
  config: RunConfig,
  protocol: number,
  turn: { checkpoint: KeptState['checkpoint']; costUsd: number; spawnedAt: number; now: number; lists: KeptLists; minLeftMs?: number },
): KeptState | null {
  const turns = (before?.turns ?? 0) + 1
  const bornAt = before?.bornAt ?? turn.spawnedAt
  const spentUsd = (before?.spentUsd ?? 0) + turn.costUsd
  const capUsd = before?.capUsd ?? config.maxBudgetUsd * KEEP_BUDGET_TURNS
  if (turns >= KEEP_MAX_TURNS || turn.now - bornAt >= KEEP_MAX_AGE_MS - (turn.minLeftMs ?? 0) || spentUsd + config.maxBudgetUsd > capUsd) return null
  return {
    sessionId: config.sessionId,
    launch: launchKey(config, protocol),
    checkpoint: { ...turn.checkpoint },
    spentUsd,
    capUsd,
    turns,
    bornAt,
    lists: turn.lists,
    ...(config.toolStamp === undefined ? {} : { stamp: config.toolStamp }),
  }
}

/** Why a start can't take the chat's kept process, or null when it may. */
export function takeRefusal(kept: KeptState, config: RunConfig, protocol: number, now: number): string | null {
  if (!keepable(config)) return 'not keepable'
  if (!config.resume || config.expect === null) return 'not a resume'
  if (config.sessionId !== kept.sessionId) return 'another session'
  if (launchKey(config, protocol) !== kept.launch) return 'another launch'
  const e = config.expect
  const c = kept.checkpoint
  if (e.mainEntries !== c.mainEntries || e.lastUuid !== c.lastUuid || e.lastUuidIndex !== c.lastUuidIndex) return 'another checkpoint'
  if (kept.spentUsd + config.maxBudgetUsd > kept.capUsd) return 'budget'
  if (kept.turns >= KEEP_MAX_TURNS || now - kept.bornAt >= KEEP_MAX_AGE_MS) return 'old'
  return null
}

/**
 * A spare process (`SESSION_PRESTART`): its launch, what its first run's `keep` must say, and when it was spawned.
 * `expect`: a resumed spare's, the checkpoint its process resumed the chat's session from.
 */
export type SpareState = { launch: string; keep: boolean; bornAt: number; expect?: ResumeExpect }

/**
 * Why a start can't take the chat's spare, or null when it may: a new chat's spare only the chat's first run (no resume,
 * a message), a resumed spare only a resume with a message whose `expect` is the checkpoint it resumed from (its
 * transcript is that one); either on the identical launch and protocol, whose `keep` (the root's word for this start: its
 * switch and `keepable`) is the one the spare's query was started for.
 */
export function spareRefusal(spare: SpareState, config: RunConfig, protocol: number, keep: boolean): string | null {
  if (spare.expect === undefined && (config.resume || config.expect !== null || config.prompt === '')) return 'not a first run'
  if (spare.expect !== undefined) {
    if (!config.resume || config.expect === null || config.prompt === '') return 'not a resume'
    if (canonical(config.expect) !== canonical(spare.expect)) return 'another checkpoint'
  }
  if (launchKey(config, protocol) !== spare.launch) return 'another launch'
  if (keep !== spare.keep) return 'another keep'
  return null
}
