// The hub test-fakes seam for ops a later package owns (Stage 1 M5-F). A package that needs a hub-side control adds one
// op file under hub/testing/ and one line to `build` below; it edits no switch. The hook reaches them through the
// one hub op `{ op: 'ext', name, args }` (fakes.ts): `args` is validated here against the op's own schema before it
// runs (an empty `args` is a read of the op's state, if it keeps any), and `reset` runs inside the hook's `reset`. The
// hook's own `state` answer is unchanged: an op reports its own state in what `run` answers.
//
// State that must outlive a restart of the singleton `__test-fakes__` object (the write store's does, #619) goes in its
// sync KV, one key an op: `run` is handed the KV to keep it, `reset` to drop it, and `restore` runs on the first bind of
// the storage in a fresh isolate (index.ts `attachFakeStorage`) to put it back.
// Rules: as ./fakes.ts (test build only; the deployable hub never carries this folder). Names are unique (checked when the list is first read).
import type { z } from 'zod'
import type { HubResult } from '../index/contract'
import { proactiveOp } from './proactive'

/** The object's sync KV as an op keeps its state in it (the hook's `var` overrides use the same one). */
export type ExtKv = Pick<SyncKvStorage, 'get' | 'put' | 'delete'>

export interface HubExtOp {
  readonly name: string
  readonly schema: z.ZodType
  run(args: unknown, kv: ExtKv): HubResult<unknown>
  /** Puts the op's fakes back as a fresh hub has them, and drops what it kept (`kv` is absent in a unit test with no object). */
  reset?(kv?: ExtKv): void
  /** Puts back what `run` kept, in a fresh isolate. Never throws: a kept value that isn't this code's is logged and dropped. */
  restore?(kv: ExtKv): void
}

/** The list is built on first read, not when this module loads: it sits in a ring with ./index.ts and ./proactive.ts, and a list built at load would reach `proactiveOp` before it exists when a file enters the ring at ./proactive. */
let list: readonly HubExtOp[] | null = null

/** One line a package, in `build`. */
const build = (): readonly HubExtOp[] => [
  proactiveOp,
]

/** Throws when two ops share a name. */
export function checkUnique(ops: readonly { name: string }[]): void {
  const seen = new Set<string>()
  for (const op of ops) {
    if (seen.has(op.name)) throw new Error(`hub test-fakes seam: two ext ops are named "${op.name}"`)
    seen.add(op.name)
  }
}

/** The ext ops (read inside functions, never at a module's top level), with their names checked unique on the first read. */
export function hubExtOps(): readonly HubExtOp[] {
  if (list === null) {
    const ops = build()
    checkUnique(ops)
    list = ops
  }
  return list
}
