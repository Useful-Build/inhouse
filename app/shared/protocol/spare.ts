// A spare session (the `SESSION_PRESTART` switch, `SPEED_VERSION` only): the Worker asks a running container's root to
// start a new chat's session process ahead of its first message (`POST /spares`), so its CLI is up when the message
// comes. The body is the start the chat's first turn would carry, less its token and its turn's own fields: nothing a
// person wrote. Until a turn takes it, the spare holds only its prestart token (`PRESTART_TOKEN_HEADER`), which lets its
// tool servers connect and list; the proxy refuses whatever else it calls.
import { z } from 'zod'
import { RunStartFields } from './index.ts'

/** `POST /spares` body: a first turn's start without the token or the turn's own fields (no message, no attachment). */
export const SpareStart = RunStartFields.omit({ runToken: true, runId: true, prompt: true, attachments: true, resume: true, expect: true, titleFrom: true, live: true, toolStamp: true, noFiles: true })
export type SpareStart = z.infer<typeof SpareStart>

/**
 * The header `POST /spares` carries the spare's prestart token in (the BrandAgent's `mintPrestart`: its tool servers may
 * connect and list, nothing else), apart from the body, so the launch the root compares with the first run's never holds
 * it and a root that predates it ignores it (its spare then holds no token, as before).
 */
export const PRESTART_TOKEN_HEADER = 'x-inhouse-prestart-token'

/** How long an unused spare waits for its chat's first turn before it is ended. */
export const SPARE_LIFE_MS = 60_000
/** The most spares one container holds at once; past it a new one is refused (it never ends a kept process). */
export const SPARE_MAX = 2

/**
 * The root's answer to `POST /spares`: 202 once it took the spare to set up (a failure from there is only logged), or 409
 * and why not. The Worker only logs it and never asks again for the same signal.
 */
export const SpareAnswer = z.union([
  z.strictObject({ started: z.literal(true) }),
  z.strictObject({ refused: z.enum(['off', 'stopping', 'chat_busy', 'full']) }),
])
export type SpareAnswer = z.infer<typeof SpareAnswer>
