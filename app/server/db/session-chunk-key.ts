// Session chunk keys (egress/store.ts writes them, r2-keys.ts `sessionChunkKey` builds them), apart from r2-keys.ts so
// readers outside the Worker's types (the evals' R2 readers) can tell a chunk from a part.
/** A chunk's name below its `<sub>/`: the first and last part it holds, its `cover` and its `body`. */
export const SESSION_CHUNK_NAME = /^c\/([0-9]{15}-[0-9]{6})\.([0-9]{15}-[0-9]{6})\.([0-9a-f]{32})\.([0-9a-f]{32})\.json$/
/**
 * Whether a `sessions/` key is a chunk: a copy of parts, so a reader that wants each transcript entry once (a transcript
 * scan, an eval's reader) skips it and reads the parts.
 */
export const isSessionChunkKey = (key: string): boolean => {
  const m = /^sessions\/[^/]+\/[^/]+\/[^/]+\/(?:m|s\/[^/]+)\/(c\/[^/]+)$/.exec(key)
  return m !== null && SESSION_CHUNK_NAME.test(m[1]!)
}
