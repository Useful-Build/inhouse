// The model picker and the Models page over HTTP: route 38, `GET /api/models`, lists only
// the modes a turn may run on now (switched off or unpriced ones are left out). The Models page must also show one that
// is switched off, so an Admin can switch it on: it comes from this list, the modes both sides read (shared/modes.ts).
// Plain code, no zod (the entry's size budget, schemas.ts).
import type { ModelMode } from '../types'
import type { Transport } from './transport'
import { MODEL_FACTS, MODES, modeSub } from '../../../shared/modes'

/** Strongest first: each mode as it ships. */
export const MODEL_CATALOG: readonly ModelMode[] = MODES.map(m => ({ id: m.id, label: m.label, model: MODEL_FACTS[m.model].name, sub: modeSub(m, m.model), effort: m.effort }))

/** What route 38 says: the modes on now (with the model and the effort Settings gives each), and the default when one is on. */
export interface ServedModels { default: string | null; modes: ModelMode[] }

/** Route 38. */
export const readModels = (http: Transport): Promise<ServedModels> => http.call({ method: 'GET', path: '/api/models', schema: 'models' })

/**
 * The models the picker and the Models page list: every one the server serves, and every catalogue model an Admin
 * switched off (`tm:<id>:on` is `off`), so it can be switched on again. A catalogue model that is on but not served
 * (unpriced) isn't listed: it can't run. Strongest first.
 */
export function listedModels(served: ServedModels | null, saved: Readonly<Record<string, string>>): ModelMode[] {
  if (!served) return []
  const byId = new Map(served.modes.map(m => [m.id, m] as const))
  const out = MODEL_CATALOG.flatMap((c): ModelMode[] => {
    const s = byId.get(c.id)
    if (s) return [s]
    return saved[`tm:${c.id}:on`] === 'off' ? [c] : []
  })
  // A model the server serves that this build's catalogue doesn't know goes last.
  for (const m of served.modes) if (!MODEL_CATALOG.some(c => c.id === m.id)) out.push(m)
  return out
}
