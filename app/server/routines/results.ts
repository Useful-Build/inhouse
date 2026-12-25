// The result handlers, by routine kind. `agent` (a team routine) has none.
// A handler reads what it needs before the end's batch and returns idempotent
// statements keyed by the slot, so a re-delivered end writes nothing twice.
import type { OutputFormat } from '../../shared/protocol/index.ts'
import type { ModelStop } from '../../shared/today-cards.ts'
import { PACK_ROUTINES } from '../packs/routines.ts'
import type { ActivityTemplateId } from '../activity/templates.ts'
import type { FieldValues } from '../activity/fields.ts'
import type { BrandAgentRpc, TurnEndPayload } from '../do/brand-agent/ports.ts'
import type { ConnectGateway, ReadGateway } from '../../hub/index/contract.ts'
import type { SlotRow } from './rows.ts'
import type { FiguresRepick } from '../today/figures-task.ts'
import type { FixTasks } from '../today/fixes.ts'
import type { PinnedRule } from '../today/rules.ts'
import type { LeftOutCount } from '../../shared/contract/today-reasons.ts'

/** The slot an end lands on, as the end handler read it. */
export interface EndSlot {
  slot_key: string
  routine_id: string
  kind: 'scheduled' | 'manual'
  local_date: string
  local_time: string | null
  claimed_at_ms: number
  /** The slot's state as the end read it: a handler writes nothing for a slot already `ended`. */
  state: string
  creator_id: string
  requested_by: string | null
  /** The tools the slot was made to leave out (render.ts `toolsOffOf`), by name: none when absent. */
  toolsOff?: readonly string[]
  /** The rules the slot was made with (today/rules.ts `rulesOf`), in the order its text numbers them: none when absent. */
  rules?: readonly PinnedRule[]
}

/** Seam B's payload as delivered: how the turn ended, its failure code or null, the structured result or null, the API error it failed on. */
export type EndOutcome = Pick<TurnEndPayload, 'outcome' | 'failure' | 'structuredOutput' | 'apiStatus' | 'ownLimit'>

export interface ResultOutput {
  statements: D1PreparedStatement[]
  /** The slot's `result_text` (the Routines page's last result); null when the handler has nothing to say. */
  summary: string | null
  /** `invalid_result`, `incomplete`, `not_connected` or `run_failed`: kept on the slot when the BrandAgent gave no failure. */
  failure?: string
  /** Why the turn failed, said more exactly than the BrandAgent's own code: kept on the slot in that code's place. */
  turnFailure?: ModelStop
  /**
   * True when the failure is shown where the run's result is (its slot, Today's card) and nowhere else: no Admin's or
   * maker's bell, no alerts post. A check that left a connected tool unread is the model's slip, not an outage.
   */
  noAlert?: true
  /** The Activity line on success instead of "Ran a routine" (a system routine's own words). */
  activity?: { template: ActivityTemplateId; fields: FieldValues }
  /**
   * The store check's own account of its read, kept on the slot (`failed_step`, `read_areas_json`,
   * `skipped_tools_json`): the step a stopped run was on, what it read before, and the tools it couldn't read at all
   * and why. Absent: the columns stay NULL.
   */
  meta?: { failedStep: string | null; readAreas: readonly string[] | null; skippedTools: readonly { tool: string; reason: string }[] }
  /** What the slot's rules left out of the store check's result, kept on the slot (`left_out_json`). Absent: the column stays NULL. */
  leftOut?: readonly LeftOutCount[]
  /** True when the store's figures aren't to be read after it: the store isn't connected, or a newer check's end reads them. */
  noFigures?: true
  /** The run's picks to deal again with the sales change, once the figures task after it stores the day's summary. */
  figuresRepick?: FiguresRepick
  /**
   * The run's report in fixed words, kept on the slot (`report_text`): a handler's turn answers with a structured
   * result, so its chat holds no report of its own. Absent: the column stays NULL.
   */
  report?: string
}

export interface ResultHandler {
  /** Sent as the turn's `outputFormat`. */
  outputFormat?: OutputFormat
  run(slot: EndSlot, end: EndOutcome, ctx: ResultContext): Promise<ResultOutput>
  /**
   * The report a run of this kind opens with (route 175), in place of any words its turn wrote: the one its end kept,
   * or fixed words for a run without one (older, still going or lost). Null: nothing to show.
   */
  report?(slot: Pick<SlotRow, 'state' | 'report_text' | 'result_text' | 'failure' | 'failed_step'>): string | null
  /**
   * The tools this kind's runs leave out now, by the vendor name a connection's address earns (its logo). A slot keeps
   * the list from when it is made (render.ts), so its turn can't list or call their connections and its end leaves
   * them out, whatever the brand's setting says by then.
   */
  toolsOff?(db: D1Database): Promise<readonly string[]>
  /** The team's rules this kind's runs follow now. A slot keeps them from when it is made, as it keeps `toolsOff`. */
  rules?(db: D1Database): Promise<readonly PinnedRule[]>
}

/** What a handler reads with: the clock, the hub's read side (`HUB`) the turn's id (its tool calls) and the run's id. */
export interface ResultContext {
  db: D1Database
  nowMs: number
  hub: Pick<ReadGateway, 'listTools'>
  /** The brand's connections and accounts, for which tools the agent can read and whether Shopify is paused. */
  connections: Pick<ConnectGateway, 'listConnections' | 'listAccounts'>
  turnId: string
  /** The run's id: what a Today item keeps as its trace. */
  runId: string
  /** Which tasks have the agent at work, for the fixes a check may close; needed as soon as one is open. */
  tasks?: FixTasks
  /** The BrandAgent's record of which of a turn's tools never answered; without it, no call is known to have failed. */
  outcomes?: Pick<BrandAgentRpc, 'failedTools'>
}

/** A pack's system routine, by its saved names (`prompt_ref` and result kind). */
export interface PackRoutine {
  promptRef: string
  kind: string
  prompt: string
  /** The Routines page's `what` for it: one line. */
  description: string
  handler: ResultHandler
}

/** The prompt, description and handler tables of `routines`. Throws on a repeated `prompt_ref` or kind. Pure: the seam tests call it. */
export function routineTablesOf(routines: readonly PackRoutine[]) {
  const prompts: Record<string, string> = {}
  const descriptions: Record<string, string> = {}
  const handlers: Record<string, ResultHandler> = {}
  for (const r of routines) {
    if (Object.hasOwn(prompts, r.promptRef)) throw new Error(`pack routines: ${r.promptRef} is listed twice`)
    if (Object.hasOwn(handlers, r.kind)) throw new Error(`pack routines: kind ${r.kind} is listed twice`)
    prompts[r.promptRef] = r.prompt
    descriptions[r.promptRef] = r.description
    handlers[r.kind] = r.handler
  }
  return { prompts, descriptions, handlers }
}

const PACK_TABLES = routineTablesOf(PACK_ROUTINES)

export const SYSTEM_PROMPTS_OF_PACKS: Readonly<Record<string, string>> = PACK_TABLES.prompts
export const SYSTEM_DESCRIPTIONS_OF_PACKS: Readonly<Record<string, string>> = PACK_TABLES.descriptions
export const RESULT_HANDLERS: Readonly<Record<string, ResultHandler>> = PACK_TABLES.handlers
