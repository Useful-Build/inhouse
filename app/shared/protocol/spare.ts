// A spare session (the `SESSION_PRESTART` switch, `SPEED_VERSION` only): the Worker asks a running container's root to
// start a new chat's session process ahead of its first message (`POST /spares`), so its CLI is up when the message
// comes. The body is the start the chat's first turn would carry, less its token and its turn's own fields: nothing a
// person wrote. Until a turn takes it, the spare holds only its prestart token (`PRESTART_TOKEN_HEADER`), which lets its
// tool servers connect and list; the proxy refuses whatever else it calls.
//
// A resumed spare (`expect` set) is a started chat's: its process resumes the chat's session from the store at start-up,
// as the SDK loads a resumed transcript before it starts the CLI, so its prestart token also reads that one chat's
// transcript (load and list, never append). Only the chat's next resume on that very checkpoint takes it.
import { z } from 'zod'
import { ResumeExpect, RunStartFields } from './index.ts'

/**
 * `POST /spares` body: a turn's start without the token or the turn's own fields (no message, no attachment). `expect`:
 * a resumed spare, the chat's checkpoint its process resumes from; absent, a new chat's spare. A root that predates
 * `expect` refuses such a body (400), and the Worker only logs it.
 */
export const SpareStart = RunStartFields.omit({ runToken: true, runId: true, prompt: true, attachments: true, resume: true, expect: true, titleFrom: true, live: true, toolStamp: true, noFiles: true })
  .extend({ expect: ResumeExpect.optional() })
export type SpareStart = z.infer<typeof SpareStart>

/**
 * The header `POST /spares` carries the spare's prestart token in (the BrandAgent's `mintPrestart`: its tool servers may
 * connect and list, nothing else), apart from the body, so the launch the root compares with the first run's never holds
 * it and a root that predates it ignores it (its spare then holds no token, as before).
 */
export const PRESTART_TOKEN_HEADER = 'x-inhouse-prestart-token'

/**
 * The header `POST /spares` carries the spare's tool stamp in: what the chat's first turn would carry as
 * `RunStart.toolStamp` were it started now with every connection on, as the prestart token lists them. A first turn
 * whose own stamp equals it takes the lists the root read under the prestart token, and reads none. A header, like the
 * token: never part of the launch, and a root that predates it ignores it (its first turn reads the lists, as before).
 */
export const PRESTART_STAMP_HEADER = 'x-inhouse-prestart-stamp'

/** How long an unused new chat's spare waits for its chat's first turn before it is ended (a resumed spare: a kept process's idle wait). */
export const SPARE_LIFE_MS = 60_000
/** The most spares one container holds at once: past it a new one takes a resumed spare's place, or is refused. */
export const SPARE_MAX = 4
/** The most of them for one person: a place is always left for somebody else's new task. */
export const SPARE_PER_PERSON = 3

/**
 * The header `POST /spares` and `POST /runs` name the person in (their member id, random bytes), so the root can share its
 * waiting places fairly between people (runner/src/server/kept.ts). Only the root reads it: a header, so it is never in
 * the launch or the config a session gets, and a root that predates it ignores it. Absent from an older Worker: its
 * sessions all count as one person's.
 */
export const PERSON_HEADER = 'x-inhouse-person'

/**
 * The header a `POST /runs` asks for the run's `cold_why` with (`RunTiming`). The root sends that field only on a run that
 * carried it: a Worker that predates the field refuses an end event that has it, and one released back over a container
 * already up would otherwise get it. A root that predates the header ignores it.
 */
export const COLD_WHY_HEADER = 'x-inhouse-cold-why'

/**
 * The root's answer to `POST /spares`: 202 once it took the spare to set up (a failure from there is only logged), or 409
 * and why not. The Worker only logs it and never asks again for the same signal.
 */
export const SpareAnswer = z.union([
  z.strictObject({ started: z.literal(true) }),
  z.strictObject({ refused: z.enum(['off', 'stopping', 'chat_busy', 'full']) }),
])
export type SpareAnswer = z.infer<typeof SpareAnswer>
