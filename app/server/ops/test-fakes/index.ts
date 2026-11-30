// The seam's import list (Stage 1 M5-F): one import and one entry per op. Later packages add theirs here and nowhere
// else in the hook. A merge conflict in this file is two packages each adding a line: keep both.
import type { FakesOp } from './registry.ts'
import { clockOp } from './clock.ts'
import { testShopOp } from './shop.ts'
import { hubUnattendedOp } from './unattended.ts'
import { proactivePollOp } from './poll.ts'

/** The ops, in the order their `reset` runs. */
export const FAKES_OPS: readonly FakesOp[] = [
  clockOp,
  testShopOp,
  hubUnattendedOp,
  proactivePollOp,
]

const seen = new Set<string>()
for (const op of FAKES_OPS) {
  if (seen.has(op.name)) throw new Error(`test-fakes seam: two ops are named "${op.name}"`)
  seen.add(op.name)
}

/** The op a body's `op` names, or undefined. */
export const fakesOpFor = (name: string): FakesOp | undefined => FAKES_OPS.find(op => op.name === name)
