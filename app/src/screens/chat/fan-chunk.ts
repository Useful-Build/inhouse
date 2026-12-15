import { chunk } from '@/lib/lazy-route'

/** New Task's card fan, outside Today's first load: a blank New Task shows the empty card slots until it is in. */
export const fanChunk = chunk(() => import('./PickFan'))
/** The day's cards alone, for the empty chat list's suggestions. The fan's chunk carries them too. */
export const setsChunk = chunk(() => import('../../state/new-task-sets'))
