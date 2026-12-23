// A slot's stored turn (p4-w2.md section 4, step 1, Opus F5): the text and every other field sent, rendered once when
// the slot is made, so a re-submit sends the same payload byte for byte whatever changed in the brand's settings since.
import type { OutputFormat } from '../../shared/protocol/index.ts'
import type { InternalSubmit } from '../do/brand-agent/ports.ts'
import { SYSTEM_MEMBER_ID } from '../db/ids.ts'
import type { SubmitSettings } from './brand.ts'
import { endTaskId, slotChatId, slotClientKey } from './keys.ts'
import { outputFormatOf, routinePrompt } from './prompts.ts'
import { RESULT_HANDLERS } from './results.ts'
import type { NewSlot, RoutineRow } from './rows.ts'
import { rulesBlock } from '../today/rules.ts'
import type { PinnedRule } from '../today/rules.ts'

/** `submit_json`: every field the submit sends besides the text, the chat and the key. */
export interface StoredSubmit extends SubmitSettings {
  priority: 'next'
  outputFormat?: OutputFormat
  /** The tools the routine's kind left out when the slot was made (results.ts `toolsOff`), by name; absent for none. */
  toolsOff?: string[]
  /**
   * Their connections' hub accounts, sorted: the one field added after the slot is made, once, before its first submit
   * (tick.ts `pinTools`, which alone can ask the hub), so every re-submit still sends the same payload.
   */
  connectionsOff?: string[]
  /**
   * The store check's: the connected tools it reads besides the store, pinned with `connectionsOff` (by the same hub
   * list, once, before the first submit) and named in the turn's text, so the turn loads each one's tools.
   */
  readTools?: ReadTool[]
  /**
   * The store check's: the store connected when its turn was first sent, null for none, pinned with the two above. Never
   * sent: it says which store a valid check was of (first-check.ts). Absent when the hub couldn't say, and on older slots.
   */
  store?: CheckedStore | null
  /** The store check's: the team's open rules when the slot was made, in the order its text numbers them; absent for none. */
  rules?: PinnedRule[]
}

/** A connected store: its connection's date in the hub (the generation) and its handle, null when the hub names none. */
export interface CheckedStore { connectedAtMs: number; shop: string | null }

/** A connected tool the check is told to read: our name for the vendor its address earns, and its tools' prefix. */
export interface ReadTool { name: string; slug: string }

/** The turn's line naming the connected tools to read: none for a check that reads the store alone. */
export const readToolsLine = (tools: readonly ReadTool[]): string =>
  `Connected tools to read in this check, besides the store: ${tools.map(t => `${t.name} (tools named \`${t.slug}_*\`)`).join('; ')}. ` +
  "Before you return the result, load each one's read tools with tool search and read it: a connected tool you never read counts as not read."

/** The slot's text with the read-tools line just before its closing "Now:" line, which stays the message's last. */
function withReadTools(text: string, tools: readonly ReadTool[] | undefined): string {
  if (tools === undefined || tools.length === 0) return text
  const at = text.lastIndexOf('\n\nNow: ')
  if (at < 0) throw new Error('submitOf: the slot text has no "Now:" line to put the tools before')
  return `${text.slice(0, at)}\n\n${readToolsLine(tools)}${text.slice(at)}`
}

/** The tools a routine's kind leaves out now (its result handler's word); none for a kind that leaves out nothing. */
export const toolsOffNow = async (db: D1Database, kind: string): Promise<readonly string[]> =>
  (Object.hasOwn(RESULT_HANDLERS, kind) ? await RESULT_HANDLERS[kind].toolsOff?.(db) : undefined) ?? []

/** What a routine's kind pins on a slot when it is made: the tools it leaves out and the rules it follows. */
export interface SlotPins { toolsOff: readonly string[]; rules: readonly PinnedRule[] }
export const slotPins = async (db: D1Database, kind: string): Promise<SlotPins> => ({
  toolsOff: await toolsOffNow(db, kind),
  rules: (Object.hasOwn(RESULT_HANDLERS, kind) ? await RESULT_HANDLERS[kind].rules?.(db) : undefined) ?? [],
})

export const END_KIND = 'routine-end'

export async function renderSlot(
  r: RoutineRow, settings: SubmitSettings,
  s: Pick<NewSlot, 'slot_key' | 'kind' | 'local_date' | 'local_time' | 'tz' | 'due_at_ms' | 'deadline_ms' | 'state' | 'reason' | 'requested_by' | 'claimed_at_ms'>,
  { toolsOff, rules }: SlotPins,
): Promise<NewSlot> {
  const outputFormat = outputFormatOf(r.kind)
  const stored: StoredSubmit = { ...settings, priority: 'next', ...(outputFormat ? { outputFormat } : {}), ...(toolsOff.length > 0 ? { toolsOff: [...toolsOff] } : {}), ...(rules.length > 0 ? { rules: [...rules] } : {}) }
  return {
    ...s,
    routine_id: r.id,
    chat_id: await slotChatId(s.slot_key),
    client_key: await slotClientKey(s.slot_key),
    // The SDK gets our system prompt as a plain string, so nothing else tells the turn the date: the slot's due instant does.
    prompt_text: `${routinePrompt(r)}${rules.length > 0 ? `\n\n${rulesBlock(rules)}` : ''}\n\nNow: ${new Date(s.due_at_ms).toISOString()}`,
    submit_json: JSON.stringify(stored),
    routine_rev: r.rev,
    creator_id: r.creator_id,
  }
}

/**
 * The submit a stored slot sends: as `m_system`, with its end task (seam B). A slot that leaves tools out is never sent
 * before their connections are on it: a turn started without them could read a tool an Admin switched off.
 */
export function submitOf(slot: { slot_key: string; chat_id: string; client_key: string; prompt_text: string; submit_json: string }): InternalSubmit {
  const s = JSON.parse(slot.submit_json) as StoredSubmit
  if (s.toolsOff !== undefined && s.toolsOff.length > 0 && s.connectionsOff === undefined) throw new Error('submitOf: the slot leaves tools out but holds no connections for them yet')
  const off = s.connectionsOff ?? []
  return {
    chatId: slot.chat_id,
    input: { clientTurnKey: slot.client_key, text: withReadTools(slot.prompt_text, s.readTools), priority: s.priority, model: s.pickerId, attachments: [], ...(off.length > 0 ? { connectionsOff: off } : {}) },
    by: { kind: 'service', memberId: SYSTEM_MEMBER_ID },
    model: s.model, pickerId: s.pickerId, effort: s.effort, sideModel: s.sideModel, maxTurns: s.maxTurns, webFetchDomains: s.webFetchDomains,
    webSearch: s.webSearch === true,
    ...(typeof s.webFetchOn === 'boolean' ? { webFetchOn: s.webFetchOn } : {}),
    ...(s.outputFormat ? { outputFormat: s.outputFormat } : {}),
    onEnd: { kind: END_KIND, id: endTaskId(slot.slot_key) },
  }
}
