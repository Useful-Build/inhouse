// The Routines page over HTTP (routes 52 to 56, 86, 175 and 194): the list, a routine's switch, Run now, delete, restore and remove for good,
// one routine's recent runs and one run's chat. Plain
// request builders (no zod here: the entry's size budget); the transport parses every answer through the shared schema,
// and the client (client.ts) makes the writes optimistic. A routine's switch is the `r:<id>` toggle (`setToggle`).
import type { RoutineRun } from '../../../shared/contract/routine'
import type { RoutineRunHistory, RoutineState, RoutinesList } from '../../../shared/contract/routines'
import type { RoutineRunChat } from '../read-parts'
import type { Contract, Transport } from './transport'

const path = (id: string, what: string) => `/api/routines/${encodeURIComponent(id)}/${what}`

/** Route 52: every routine, the deleted ones apart, and each one's switch. */
export const readRoutines = (http: Transport): Promise<RoutinesList> => http.call({ method: 'GET', path: '/api/routines', schema: 'routines' })

/** Route 53: a routine's switch, against its `rev`. Answers the routine and its switch. */
export const setRoutineToggle = (http: Transport, k: Contract, id: string, on: boolean, ifRev: number): Promise<RoutineState> =>
  http.call({ method: 'PUT', path: path(id, 'enabled'), schema: 'routineState', json: k.BODIES.routineEnabled.parse({ on, ifRev }) })

/** A Run now's key: 32 hex characters, no `.` (the route's rule). */
export const newRunKey = (): string => crypto.randomUUID().replaceAll('-', '')

/** Route 54: one Run now, idempotent by `clientKey` (a retry sends the same key). */
export const postRoutineRun = (http: Transport, k: Contract, id: string, clientKey: string): Promise<RoutineRun> =>
  http.call({ method: 'POST', path: path(id, 'run'), schema: 'routineRun', json: k.BODIES.routineRun.parse({ clientKey }) })

/** Routes 55, 56 and 194: delete, restore or remove for good, against the routine's `rev`. Answers the routine and its switch. */
export const postRoutineRev = (http: Transport, k: Contract, id: string, what: 'delete' | 'restore' | 'purge', ifRev: number): Promise<RoutineState> =>
  http.call({ method: 'POST', path: path(id, what), schema: 'routineState', json: k.BODIES.routineRev.parse({ ifRev }) })

/** Route 86: one routine's own recent runs, newest first. */
export const readRoutineRuns = (http: Transport, id: string): Promise<RoutineRunHistory> =>
  http.call({ method: 'GET', path: path(id, 'runs'), schema: 'routineRuns' })

/** Route 175: one run's chat, read-only, newest first from `cursor`. */
export const readRoutineRunChat = (http: Transport, id: string, chatId: string, cursor?: string): Promise<RoutineRunChat> =>
  http.call({ method: 'GET', path: `${path(id, 'runs')}/${encodeURIComponent(chatId)}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`, schema: 'routineRunChat' })
