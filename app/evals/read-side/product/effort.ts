// The run's effort, pinned to medium for every model (Wasim's decision) through the product's own settings API, audited, as
// morning-check/remote.ts ensureDefaultModel writes `g:mode`: the technical setting `tm:<picker>:effort` (settings-table.ts,
// a label from EFFORT_LABELS; server/model/catalog.ts resolveModel reads it for every turn). The seeded Admin PUTs the
// label with the setting's revision, then the value is read back. Anything but the label read back stops the run.
// The previous value is put back at the end and on signals; a key that was never set goes back to the mode's own
// default label (the same effort resolveModel uses for a missing key: the API has no way to unset it).
import { EFFORT_BY_LABEL } from '../../../server/model/catalog.ts'
import { MODES } from '../../../shared/modes.ts'
import type { Mode } from '../../../shared/modes.ts'
import { PICKER_OF } from '../../targets/product.ts'
import type { ApiCall } from '../../morning-check/remote.ts'

export interface SettingsApi { admin: ApiCall }

/** The label the run pins: Medium (args.ts EFFORT). */
export const EFFORT_LABEL = 'Medium'
const LABELS = Object.keys(EFFORT_BY_LABEL)

const said = (what: string, r: { status: number; json: unknown }) => new Error(`read-side: ${what} answered ${r.status}`)

/** The mode that runs an API model id. */
function modeOf(apiId: string): Mode {
  const mode = MODES.find((m) => m.id === PICKER_OF[apiId])
  if (!mode) throw new Error(`read-side: no mode runs ${apiId}`)
  return mode
}

/** The setting's key for an API model id. */
export const effortKey = (apiId: string): string => `tm:${modeOf(apiId).id}:effort`

/** The default effort's label for an API model id. */
export const defaultLabel = (apiId: string): string => {
  const { effort } = modeOf(apiId)
  return Object.entries(EFFORT_BY_LABEL).find(([, e]) => e === effort)![0]
}

async function readSetting(api: SettingsApi, key: string): Promise<{ value: unknown; rev: number }> {
  const r = await api.admin('GET', '/api/settings/technical')
  if (r.status !== 200) throw said('GET /api/settings/technical', r)
  const items = (r.json as { items?: { key: string; value?: unknown; rev?: number }[] } | null)?.items
  if (!Array.isArray(items)) throw new Error('read-side: GET /api/settings/technical has no items')
  const row = items.find((i) => i.key === key)
  return { value: row?.value, rev: row?.rev ?? 0 }
}

/** Writes `label` to `key` (when it differs) and reads it back; throws on any refusal or a different value. */
export async function writeEffort(api: SettingsApi, key: string, label: string): Promise<void> {
  if (!LABELS.includes(label)) throw new Error(`read-side: ${JSON.stringify(label)} is not an effort label`)
  const now = await readSetting(api, key)
  if (now.value !== label) {
    const put = await api.admin('PUT', `/api/settings/technical/${encodeURIComponent(key)}`, { value: label, ifRev: now.rev })
    if (put.status !== 200) throw said(`setting ${key} to ${label}`, put)
  }
  const back = await readSetting(api, key)
  if (back.value !== label) throw new Error(`read-side: ${key} reads back ${JSON.stringify(back.value)}, not ${label}: refusing to run on another effort`)
}

/**
 * Pins the model's effort to Medium and returns how to put it back (idempotent: the second call does nothing). The value put
 * back is the one read before the write, or the catalogue default label when the key was never set.
 */
export async function pinEffort(api: SettingsApi, apiId: string): Promise<() => Promise<void>> {
  const key = effortKey(apiId)
  const was = (await readSetting(api, key)).value
  const restoreTo = typeof was === 'string' && LABELS.includes(was) ? was : defaultLabel(apiId)
  let restored = false
  const restore = async () => {
    if (restored) return
    restored = true
    await writeEffort(api, key, restoreTo)
  }
  try {
    await writeEffort(api, key, EFFORT_LABEL)
  } catch (e) {
    // A half-made write is put back before the refusal leaves; a failed put-back is said with it.
    try {
      await restore()
    } catch (r) {
      throw new Error(`${e instanceof Error ? e.message : String(e)}; and putting ${key} back to ${restoreTo} failed: ${r instanceof Error ? r.message : String(r)}`, { cause: e })
    }
    throw e
  }
  return restore
}
