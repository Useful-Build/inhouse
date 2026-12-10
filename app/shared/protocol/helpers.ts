// The helpers' definitions in a run's start (`RunStart.agents`, from `HELPERS_VERSION`): their names and words only.
// Part of the wire protocol (index.ts re-exports all of it); kept apart so index.ts stays under its size cap.
import { z } from 'zod'

const utf8 = new TextEncoder()

/** The helpers' names. The runner owns each one's tool list (`guards/agents.ts`); the server can't widen it. */
export const HELPER_NAMES = ['researcher', 'analyst'] as const
export type HelperName = (typeof HELPER_NAMES)[number]
/**
 * The caps on one helper's words, in UTF-8 bytes. With no control character but a newline or tab, JSON writes each byte
 * at most twice over, so both helpers at their caps add under 19 KiB to a start, which keeps a start at every field's cap
 * under `RUN_START_MAX_BYTES` (wire.test.ts).
 */
export const HELPER_DESCRIPTION_MAX_BYTES = 512
export const HELPER_PROMPT_MAX_BYTES = 4 * 1024
// eslint-disable-next-line no-control-regex
const HELPER_CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/
const helperText = (max: number) =>
  z.string().min(1).refine((t) => utf8.encode(t).length <= max && !HELPER_CONTROL.test(t), { message: `over ${max} bytes, or a control character` })

/** One helper as the server defines it: its words only. No tools and no model: the runner owns those. */
export const HelperDef = z.strictObject({
  description: helperText(HELPER_DESCRIPTION_MAX_BYTES),
  prompt: helperText(HELPER_PROMPT_MAX_BYTES),
})
export type HelperDef = z.infer<typeof HelperDef>

/** `RunStart.agents`: both helpers, exactly these two names. */
export const HelperAgents = z.strictObject({ researcher: HelperDef, analyst: HelperDef })
export type HelperAgents = z.infer<typeof HelperAgents>
