// A saved file's `parts` on the wire: a workbook's sheets or a PDF's pages.

/**
 * The first version whose `file_saved` may carry `parts`. A runner strips it for a Worker below it (`savedForPeer`).
 */
export const PARTS_VERSION = 12
/** The most sheets or pages a saved file is said to have; past it the runner says none. */
export const FILE_PARTS_MAX = 100_000

/** A `file_saved` event as a Worker speaking `version` may get it: without `parts` below `PARTS_VERSION`. */
export function savedForPeer<T extends { parts?: number }>(event: T, version: number): T {
  if (version >= PARTS_VERSION || event.parts === undefined) return event
  const { parts: _, ...rest } = event
  return rest as T
}
