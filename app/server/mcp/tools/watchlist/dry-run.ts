// The suggestion's dry run (Stage 1 M5-W, N56): a script the agent proposes runs once, now, before anything is written.
// It runs **in the calling chat's own run scope** (`{ kind: 'run', runId, principalId }`, never a server scope: nothing
// server-scoped runs for a suggestion, so nothing does while the switch is off) with the unattended options (N64: the
// background channel list, and so the unattended read set), so a suggestion can't read what a background poll couldn't,
// and it spends that run's own code-mode cap (50 scripts per run key an hour), the person's authority narrowed.
//
// What this file holds: the wiring the egress hands the tool (`WatchWiring`), the hub adapter that makes the call, and the
// judge that decides, from the script's own answer, whether it is a check the server can poll. The tools a script called
// become the check's `tools_json`: the only tools a poll may call (P1b enforces it in the hub).
//
// A gap the hub still has (reported in the PR, for M5-P1b and M5-E2): `code_run`'s answer names no tools, and the hub's
// unattended set doesn't yet admit `code_run` itself. The adapter asks for the tools in the answer's `tools` field; an
// answer without one is `unavailable`, never an empty allowlist. Until the egress hands the tool a real wiring
// (M5-E2), no wiring exists and the tool is neither listed nor served.
import { z } from 'zod'
import type { CallerScope, CallToolOptions, HubResult, UnattendedOptions } from '../../../../hub/index/contract.ts'
import { PollResultSchema, WATCH_LIMITS, WatchToolSchema } from '../../../../shared/contract/watchlist.ts'
import type { WatchDefinition } from '../../../../shared/contract/watchlist.ts'

/** The run scope the dry run is made in: the chat's own run, the person's principal. */
export type DryRunScope = Extract<CallerScope, { kind: 'run' }>

export interface DryRunRequest {
  script: string
  scope: DryRunScope
  options: { unattended: UnattendedOptions }
}

export type DryRunAnswer =
  | { ok: true; result: unknown; tools: readonly string[] }
  /** The script threw or returned an error; `detail` is its own text (bounded), for the agent to fix it. */
  | { ok: false; why: 'script_error'; detail: string }
  /** A cap (the run's scripts, calls, bytes, time) was passed. */
  | { ok: false; why: 'over_cap' }
  /** The hub couldn't run it (paused, unconfigured, refused, or its answer names no tools). */
  | { ok: false; why: 'unavailable' }

/** What the egress hands the tool (`ToolDeps.watch`). Absent or `on()` false: the tool isn't listed, and a call is refused. */
export interface WatchWiring {
  /** The build switch (`proactiveBuildOn`, server/proactive/switch.ts), read at each call. */
  on(): boolean
  dryRun(request: DryRunRequest): Promise<DryRunAnswer>
}

/** The hub's read gateway as the dry run uses it (`ReadGatewayLike`'s `callTool`). */
export interface DryRunHub {
  callTool(scope: CallerScope, name: string, args: Record<string, unknown>, options?: CallToolOptions): Promise<HubResult<unknown>>
}

const ERROR_DETAIL_MAX = 300
const ToolsSchema = z.array(WatchToolSchema).max(WATCH_LIMITS.toolsMax)
const AnswerSchema = z.looseObject({ result: z.unknown().optional(), error: z.string().optional(), tools: z.unknown().optional() })

/** The dry run through the hub's `code_run`, in the request's scope with its options exactly as given. */
export const hubDryRun = (hub: DryRunHub): WatchWiring['dryRun'] => async ({ script, scope, options }) => {
  const r = await hub.callTool(scope, 'code_run', { code: script }, options)
  if (!r.ok) return { ok: false, why: r.error.code === 'rate_limited' ? 'over_cap' : 'unavailable' }
  const a = AnswerSchema.safeParse(r.value)
  if (!a.success) return { ok: false, why: 'unavailable' }
  // An answer framed as outside data (a connection was read, or earlier runs of the code are unknown) can't be judged here: its
  // error text may be that connection's, and a watchlist check reads Shopify and Slack only. Refused, never passed on unframed.
  if ('outside' in a.data) return { ok: false, why: 'unavailable' }
  if (a.data.error !== undefined) return { ok: false, why: 'script_error', detail: [...a.data.error].slice(0, ERROR_DETAIL_MAX).join('') }
  const tools = ToolsSchema.safeParse(a.data.tools)
  if (!tools.success || !('result' in a.data)) return { ok: false, why: 'unavailable' }
  return { ok: true, result: a.data.result, tools: tools.data }
}

export type Judged =
  | { ok: true; tools: string[] }
  | { refused: 'bad_shape' | 'bad_items' | 'bad_tools'; detail: string }

const isText = (v: unknown): v is string => typeof v === 'string'

/**
 * Whether the dry run's answer is a check the server can poll (N56, N60): the script's `result` is `{ complete, items }`
 * with at most 200 items; each item has its `entity` as a text of 1 to 200 characters, the rule's field with the type
 * the rule's value has, and every `watch` field. A check that finds nothing today is fine (no items to look at). The tools
 * it called are kept sorted and once each.
 */
export function judgeDryRun(def: WatchDefinition, answer: { result: unknown; tools: readonly string[] }): Judged {
  const tools = ToolsSchema.safeParse(answer.tools)
  if (!tools.success) return { refused: 'bad_tools', detail: 'the tools it called are not a list of tool names' }
  const result = PollResultSchema.safeParse(answer.result)
  if (!result.success) return { refused: 'bad_shape', detail: 'it must return { complete: true or false, items: [...] } with at most 200 items, each an object' }
  const wantsNumber = typeof def.rule.value === 'number'
  for (const [i, item] of result.data.items.entries()) {
    const entity = item[def.entity]
    if (!isText(entity) || entity.length < 1 || entity.length > WATCH_LIMITS.entityMax) {
      return { refused: 'bad_items', detail: `item ${i} has no \`${def.entity}\` as a text of 1 to ${WATCH_LIMITS.entityMax} characters` }
    }
    const value = item[def.rule.field]
    if (wantsNumber ? typeof value !== 'number' || !Number.isFinite(value) : !isText(value)) {
      return { refused: 'bad_items', detail: `item ${i} has no \`${def.rule.field}\` as ${wantsNumber ? 'a number' : 'a text'}, which the rule compares` }
    }
    for (const f of def.watch) {
      if (!Object.hasOwn(item, f)) return { refused: 'bad_items', detail: `item ${i} has no \`${f}\`, which the check watches` }
    }
  }
  return { ok: true, tools: [...new Set(tools.data)].sort() }
}
