// What a routine reads from the brand's settings: the zone (`g:tz`) and the turn
// settings route 29 resolves (api/runs.ts `resolveTurnSettings`), so a routine's turn runs on the brand's model,
// effort, side model, step cap, WebFetch hosts and web switches like a person's. Not the stage: no routine
// waits on it, and nothing here reads it (the technical `stage` setting stays, unread).
import { settingSpec } from '../../shared/contract/settings.ts'
import type { SettingRecord, SettingScope } from '../../shared/contract/settings.ts'
// The two route modules load on first use: statically they would pull the request path's Vite-only imports into
// everything that imports the routine store (the D1 stores, which Node scripts load: scripts/sandbox/seed-remote.mjs).
import type { ResolvedTurn } from '../api/runs.ts'
import { MODES } from '../../shared/modes.ts'
import { CATALOG, resolveModel } from '../model/catalog.ts'
import type { SettingsView } from '../model/catalog.ts'
import { DEFAULT_TZ } from '../usage/month.ts'

export interface BrandFacts {
  /** The zone, or `invalid` when the stored value isn't a zone this runtime knows (fail loud: the tick decides nothing). */
  tz: string | { invalid: string }
}

const rows = async (db: D1Database) =>
  (await db.prepare("SELECT key, value_json, rev FROM settings WHERE owner = 'brand'").all<{ key: string; value_json: string; rev: number }>()).results

/** The brand's web switches: a stored row that doesn't parse turns them off for a routine turn. */
const WEB_SWITCHES = new Set(['t:websearch', 't:webfetch_on'])
/** How far reading web pages reaches: a stored row of either that doesn't parse leaves no website for a routine turn. */
const WEB_REACH = new Set(['t:webfetch', 't:webfetch_mode'])

const parse = (json: string): unknown => {
  try {
    return JSON.parse(json)
  } catch {
    return undefined
  }
}

/** Whether the runtime knows the zone (Intl throws `RangeError` for one it doesn't). */
export function knownZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

export async function brandFacts(db: D1Database): Promise<BrandFacts> {
  const all = await rows(db)
  const tzRow = all.find(r => r.key === 'g:tz')
  const stored = tzRow ? parse(tzRow.value_json) : null
  // A reset stores null: the default zone. Any other value must be a zone, else the tick stops deciding (signal red).
  const tz = !tzRow || stored === null ? DEFAULT_TZ : typeof stored === 'string' && knownZone(stored) ? stored : { invalid: String(stored) }
  return { tz }
}

/** The origin of the routine whose run this chat is, or undefined for any other chat. */
export async function routineOriginOfChat(db: D1Database, chatId: string): Promise<'system' | 'team' | undefined> {
  const origin = await db.prepare(
    'SELECT r.origin FROM routine_slots s JOIN routines r ON r.id = s.routine_id WHERE s.chat_id = ? ORDER BY s.claimed_at_ms DESC LIMIT 1',
  ).bind(chatId).first<'system' | 'team'>('origin')
  return origin ?? undefined
}

/** What a routine's turn is submitted with, besides its text: stored once on the slot (`submit_json`) and re-sent as is. */
export type SubmitSettings = ResolvedTurn

/**
 * The weakest model a system routine (the store check) runs on. On house the store check ran on Haiku at Low effort
 * and returned "couldn't read" without a single read in 3 of 7 runs; every Opus run passed, and its eval is graded on
 * Sonnet (Wasim, 2026-12-09).
 */
export const SYSTEM_ROUTINE_FLOOR = 'sonnet'

/**
 * The model a routine runs on: the Settings page's default model (`g:mode`, by its label) when it's usable, else the
 * picker's default (`opus`), else the first usable one; then route 29's resolution for the rest. A system routine
 * (`origin` `system`) whose pick is weaker than `SYSTEM_ROUTINE_FLOOR` runs on the weakest usable model at or above the
 * floor instead (the floor, else Smart, else Max, as they ship); only with none of them switched on does it keep the pick. A team
 * routine, and any other caller, keeps the pick. A refusal (every model off) comes back as it is: the tick then decides
 * nothing and the routines signal goes red on the lag.
 */
export async function submitSettings(db: D1Database, origin?: 'system' | 'team'): Promise<SubmitSettings | { refused: { code: string; reason?: string } }> {
  // The brand and technical rows (the web switches are brand settings), each listed under its own scope as the
  // settings store lists them. A web row whose value doesn't parse fails closed, as the egress does (it refuses on the
  // same row): `undefined` would read as never set, which is on for `t:webfetch_on`.
  // A switch reads as off. When the mode or the host list is corrupt, both read as `false`: the
  // mode becomes `list` for `webFetchMode` (even a valid `open` beside a corrupt list: the egress reads both rows
  // and refuses), and the list becomes no host for `resolveTurnSettings`, so neither leaves a website.
  const all = await rows(db)
  const reachBroken = all.some(r => WEB_REACH.has(r.key) && parse(r.value_json) === undefined)
  const valueOf = (key: string, json: string): SettingRecord['value'] => {
    const v = parse(json)
    if (WEB_REACH.has(key) && reachBroken) return false
    return (v === undefined && WEB_SWITCHES.has(key) ? false : v) as SettingRecord['value']
  }
  const stored = all.map(r => ({ scope: settingSpec(r.key)?.scope, record: { key: r.key, value: valueOf(r.key, r.value_json), rev: r.rev, updatedAt: null, updatedBy: null } }))
  const ofScope = (scope: SettingScope): SettingRecord[] => stored.filter(r => r.scope === scope).map(r => r.record)
  const technical = ofScope('technical')
  const view: SettingsView = Object.fromEntries(technical.map(r => [r.key, r.value as string | boolean | null]))
  const byLabel = MODES.find(m => m.label === view['g:mode'])
  const [{ DEFAULT_MODEL_ID }, { resolveTurnSettings }] = await Promise.all([import('../api/models.ts'), import('../api/runs.ts')])
  const choices = [byLabel?.id, DEFAULT_MODEL_ID, ...MODES.map(m => m.id)].filter((id): id is string => id !== undefined)
  // How weak the model a mode runs on now is (CATALOG is strongest first), or null when the mode can't run.
  const rankOf = (id: string): number | null => {
    const r = resolveModel(id, view)
    return 'refused' in r ? null : CATALOG.findIndex(m => m.id === r.model.id)
  }
  const picked = choices.find(id => rankOf(id) !== null) ?? DEFAULT_MODEL_ID
  const floor = CATALOG.findIndex(m => m.id === SYSTEM_ROUTINE_FLOOR)
  const belowFloor = origin === 'system' && (rankOf(picked) ?? 0) > floor
  // The weakest first; of two modes on one model, the later (the one that thinks less, as they ship).
  const atOrAboveFloor = MODES.flatMap(m => { const rank = rankOf(m.id); return rank !== null && rank <= floor ? [{ id: m.id, rank }] : [] })
    .reverse().sort((a, b) => b.rank - a.rank)
  const pickerId = belowFloor ? atOrAboveFloor[0]?.id ?? picked : picked
  const resolved = await resolveTurnSettings({ list: async (_owner, scope) => ofScope(scope) }, pickerId)
  if ('refused' in resolved) return { refused: resolved.refused }
  return resolved
}
