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
 * The plain load's answer header: the id of the key's last part, so a run's new parts sort after it. A key with no part,
 * or a Worker from before it, sends none. A header, not a body field: a runner that doesn't know it ignores it, while
 * its strict `StoreLoadResult` would refuse the whole load.
 */
export const LAST_PART_HEADER = 'x-inhouse-last-part'
/**
 * `POST /store/load` -> `StoreLoadResult` (`entries: null` for a key never written), with `LAST_PART_HEADER`. With
 * `delta` (only from a runner whose start says `storeDelta`) -> `StoreDeltaResult`: the parts after `delta.after` (every
 * part when null).
 */
export const StoreLoad = z.strictObject({ key: StoreKey, delta: z.strictObject({ after: StorePart.nullable() }).optional() })
export const StoreLoadResult = z.strictObject({ entries: z.array(StoreEntry).nullable() })
/**
 * What a key's parts at or before a point were: how many, and a SHA-256 (hex) over each one's id and R2 etag, one line
 * each in part order. Any part added, removed or rewritten there changes it.
 */
export const StoreFingerprint = z.strictObject({ count: z.int().nonnegative(), digest: z.string().regex(/^[0-9a-f]{64}$/) })
export type StoreFingerprint = z.infer<typeof StoreFingerprint>
/**
 * A delta load's answer: the entries of the parts after `delta.after`, in part order; `last`, the id of the last part
 * listed (`delta.after` when none is newer); and `fingerprint`, of the parts at or before `delta.after` (of every part
 * listed when `after` is null, so a first load's fingerprint is of the parts up to its `last`). `entries` is null only
 * for a key never written (`after` null, no part).
 */
export const StoreDeltaResult = z.strictObject({ entries: z.array(StoreEntry).nullable(), last: StorePart.nullable(), fingerprint: StoreFingerprint })
/** `POST /store/list-subkeys` -> `StoreSubkeys`. */
export const StoreListSubkeys = z.strictObject({ key: StoreKey.omit({ subpath: true }) })
export const StoreSubkeys = z.strictObject({ subkeys: z.array(z.string().min(1).max(512)) })
