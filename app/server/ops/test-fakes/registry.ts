// The test-fakes seam (Stage 1 M5-F). A package that needs a control on route 76 (`POST /api/ops/test-fakes`) adds one op
// file in this folder and one line in ./index.ts; it edits no switch and no shared file. An op is `{ name, schema, run }`:
// the hook (../test-fakes.ts `runTestFakes`) finds it by the body's `op`, validates the whole body against `schema` (a
// bad body is a 400 and nothing runs), and answers what `run` returns. `reset` runs after the hub's own reset, so a
// package's teardown through the hook's `reset` puts its state back too.
//
// Rules: this folder is in the test build only (`@test-fakes` resolves to ../test-fakes.ts there and to the off stand-in
// elsewhere, vite.config.ts); nothing outside ../test-fakes.ts imports a file here, and check-product-build.mjs part 9 fails
// a deployable Worker that carries any of them. An op's name is unique and never one of the hook's built-in ops. Like the
// built-in ops, an op may stand close to auth (an impersonation, a stand-in admission): say so in its header.
import type { z } from 'zod'
import type { TestFakesAnswer, TestFakesEnv } from '../test-fakes.ts'

export interface FakesOp<S extends z.ZodType = z.ZodType> {
  /** The body's `op`. Lower-case, unique, not a built-in op's name (index.test.ts). */
  readonly name: string
  /** The whole body, `op` included (a strict object: an unknown field is a 400). */
  readonly schema: S
  run(op: z.infer<S>, env: TestFakesEnv): Promise<TestFakesAnswer>
  /** Puts the op's state back as a fresh deploy has it. Runs after the hub's reset, in list order. */
  reset?(env: TestFakesEnv): Promise<void>
}

/** Types an op's `run` against its own schema; the list holds them with the schema's type erased. */
export const defineFakesOp = <S extends z.ZodType>(op: FakesOp<S>): FakesOp => op as unknown as FakesOp

export const ok = (body: unknown): TestFakesAnswer => ({ status: 200, body })
export const refuse = (status: number, code: string, detail?: string): TestFakesAnswer => ({ status, body: { error: { code, ...(detail ? { detail } : {}) } } })
