import { chunk } from '../lib/lazy-route'

/**
 * The startup logo's code. Only a first visit (or one after signing out) draws it, so it stays out of what every visit
 * loads first. The app never waits for it: ready before it arrives, the app shows with no logo drawn.
 */
export const handoffChunk = chunk(() => import('./Handoff'))
