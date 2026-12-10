// The loopback proxy's store routes (the session calls them; the Worker's egress serves them, scoped to the run's chat by
// its token). Paths are relative to the proxy's `/store/`.
import { z } from 'zod'

/** The SDK's session key. `subpath` is set for subagent transcripts and is opaque to the store. */
export const StoreKey = z.strictObject({
  projectKey: z.string().min(1).max(512),
  sessionId: z.uuid(),
  subpath: z.string().min(1).max(512).optional(),
})
export type StoreKey = z.infer<typeof StoreKey>
/** A transcript line, passed through as data. */
export const StoreEntry = z.looseObject({ type: z.string(), uuid: z.string().optional() })

/** A stored part's id: the time, then a counter. Ids sort in append order, so the store reads parts in id order. */
export const StorePart = z.string().regex(/^[0-9]{15}-[0-9]{6}$/)

/**
 * `POST /store/append`. One stored part per batch: `part` sorts in append order, and a batch sent again (the SDK's
 * retry, or the runner's repair) carries the same `part`, so the store overwrites it rather than adding a copy.
 */
export const StoreAppend = z.strictObject({ key: StoreKey, entries: z.array(StoreEntry), part: StorePart })
/**
 * `POST /store/load` -> `StoreLoadResult` (`entries: null` for a key never written). With `delta` (only from a runner
 * whose start says `storeDelta`) -> `StoreDeltaResult`: the parts after `delta.after` (every part when null).
 */
export const StoreLoad = z.strictObject({ key: StoreKey, delta: z.strictObject({ after: StorePart.nullable() }).optional() })
export const StoreLoadResult = z.strictObject({ entries: z.array(StoreEntry).nullable() })
/**
 * A delta load's answer: the entries of the parts after `delta.after`, in part order, and `last`, the id of the last part
 * listed (`delta.after` when none is newer). `entries` is null only for a key never written (`after` null, no part).
 */
export const StoreDeltaResult = z.strictObject({ entries: z.array(StoreEntry).nullable(), last: StorePart.nullable() })
/** `POST /store/list-subkeys` -> `StoreSubkeys`. */
export const StoreListSubkeys = z.strictObject({ key: StoreKey.omit({ subpath: true }) })
export const StoreSubkeys = z.strictObject({ subkeys: z.array(z.string().min(1).max(512)) })
