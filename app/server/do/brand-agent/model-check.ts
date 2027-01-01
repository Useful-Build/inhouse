// The start's model check: is the turn's mode (its picker id) still on, with a model we can price, in the
// brand's technical settings? The same rule route 29 applies (`resolveModel`), read again from D1 when the turn starts.
import { BRAND_OWNER } from '../../db/settings.ts'
import type { Stores } from '../../db/stores.ts'
import { CATALOG, modelByApiId, resolveModel, weakerModel } from '../../model/catalog.ts'
import type { CatalogModel, SettingsView } from '../../model/catalog.ts'
import { MODES } from '../../../shared/modes.ts'
import { webSearchOn } from '../../../shared/contract/settings-table.ts'

/** A mode's id: can it run? Or, for a turn on this API id, can the cheapest mode run, on a model weaker than it? */
export type ModelAsk = string | { cheaperThan: string }

/** One settings read answers for everything asked, in order. `catalog` is for tests only (an unpriced copy). */
export function modelUsable(stores: Pick<Stores, 'settings'>, catalog: readonly CatalogModel[] = CATALOG): (asks: readonly ModelAsk[]) => Promise<boolean[]> {
  return async asks => {
    const settings: Record<string, string | boolean | null> = {}
    for (const s of await stores.settings.list(BRAND_OWNER, 'technical')) settings[s.key] = s.value as string | boolean | null
    return asks.map(ask => {
      const r = resolveModel(typeof ask === 'string' ? ask : MODES.at(-1)!.id, settings as SettingsView, catalog)
      return !('refused' in r) && (typeof ask === 'string' || weakerModel(r.model.apiId, ask.cheaperThan))
    })
  }
}

/** The brand's web search switch (`t:websearch`, an Admin's) read again when a turn starts. Throws when it can't be read. */
export function brandWebSearch(stores: Pick<Stores, 'settings'>): () => Promise<boolean> {
  return async () => {
    const row = (await stores.settings.list(BRAND_OWNER, 'brand')).find(s => s.key === 't:websearch')
    return webSearchOn(row?.value)
  }
}

// With one check per model call (`ADMIT_ONE_CALL`) the egress keeps the turn's own models and web search switch, so they
// are settled when the turn starts: a model or switch turned off while it waited (in the queue, or parked on a
// question) is off for it. A side or helpers' model now off falls to the turn's own model, as route 29 picks it
// (`resolveModel`, `pickSubagentModel`). Those two are always Haiku and Sonnet, each on the switch of the mode spelled
// like it (`helperModel`), so their model's key is the id to ask. The turn's own model is never asked that way: two modes
// may run it, and only its picker id says which.

type TurnModels = { turn_id: string; model: string; side_model: string; subagent_model: string | null }

/**
 * The picker id of a turn's other model to check again: null when it is the turn's own model (checked already) or none.
 * An id the catalogue doesn't know checks as off.
 */
function pickerOf(apiId: string | null, turnModel: string): string | null {
  if (apiId === null || apiId === turnModel) return null
  return modelByApiId(apiId)?.id ?? `unknown:${apiId}`
}

/** The picker ids the start asks about beyond the turn's own: its side model's, then its helpers', each only if other. */
export function recheckIds(t: TurnModels): string[] {
  return [pickerOf(t.side_model, t.model), pickerOf(t.subagent_model, t.model)].filter(id => id !== null)
}

/** The turn's row from what the start read: `usable` answers `recheckIds(t)` in order; `webSearch` unread keeps it. */
export function settleTurnSwitches(sql: SqlStorage, t: TurnModels, usable: boolean[], webSearch: boolean | undefined): void {
  const answers = [...usable]
  const sideOn = pickerOf(t.side_model, t.model) === null || answers.shift() === true
  const helpersOn = pickerOf(t.subagent_model, t.model) === null || answers.shift() === true
  sql.exec(
    `UPDATE turns SET side_model = CASE WHEN ? THEN side_model ELSE model END,
      subagent_model = CASE WHEN subagent_model IS NULL OR ? THEN subagent_model ELSE model END,
      web_search = CASE WHEN ? THEN web_search WHEN ? THEN 'on' ELSE NULL END WHERE turn_id = ?`,
    sideOn ? 1 : 0, helpersOn ? 1 : 0, webSearch === undefined ? 1 : 0, webSearch === true ? 1 : 0, t.turn_id)
}
