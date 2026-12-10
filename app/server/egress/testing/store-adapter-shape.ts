// The part of the runner's store adapter (runner/src/store/adapter.ts) the store route's tests drive, as types only, so
// both packages' type checks read it: the runner's holds the real module to it (runner/test/store/adapter-shape.test.ts).
// Test code only.
export type Key = { projectKey: string; sessionId: string; subpath?: string }
export type Entry = { type: string; uuid?: string; [k: string]: unknown }
export type MainState = { mainEntries: number; lastUuid: string | null; lastUuidIndex: number | null }
export type CheckpointResult = { ok: true; entries: number; repaired: number; main: MainState | null } | { ok: false; error: string; repaired: number }
export type Fetch = (url: string, init: { method: string; headers?: Record<string, string>; body?: unknown }) => Promise<Response>
export type Adapter = {
  store: { append(key: Key, entries: Entry[]): Promise<void>; load(key: Key): Promise<Entry[] | null>; listSubkeys?(key: Key): Promise<string[]> }
  checkpoint(): Promise<CheckpointResult>
  resumeCheck(): { state: string; error?: string }
}
/** The options the tests pass. Each must be one the real adapter takes, under the same name. */
export type AdapterDeps = {
  fetch: Fetch
  proxyUrl: string
  now?: () => number
  expect?: MainState | null
  delta?: boolean
  log?: (entry: Record<string, unknown>) => void
}
export type AdapterModule = {
  createStoreAdapter(deps: AdapterDeps): Adapter
  partId(nowMs: number, n: number): string
}
