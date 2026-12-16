// Moving the hub's SignIn objects home. An object stays where it was made, and house's were made in western Europe
// before every reach carried the home region's hint (shared/home-region.ts), so each call from the hub crossed the
// Atlantic. The hub now reaches every SignIn object by a new name, made in the home region; on its first wake the new
// object freezes the old one (no alarm, no more answers, its running calls finished) and copies every stored entry as
// is: a sealed envelope's AAD names the account, never the object, so the copy opens unchanged and nothing is re-sealed.
// The old object is kept, frozen, as the rollback. Only this module names the suffix; signin.ts does the move.
// https://developers.cloudflare.com/durable-objects/reference/data-location/ and .../api/id/ (`ctx.id.name`), read 2026-12-16
import { homeObject } from '../../shared/home-region'

// After a rollback to code that predates the move, the frozen originals take writes again, while every moved object
// keeps its moved mark and would never copy again. So any re-land after such a rollback bumps this suffix (`|home2`),
// and every object moves again from its old name (freezing an object already frozen re-reads its current entries).
const SUFFIX = '|home'

/** The name the hub reaches an object by now: the old name with the home suffix. */
export const movedName = (name: string): string => name + SUFFIX

/** The old name a moved object copies from, or null for an object reached by an old name (or with no name). */
export const movedFrom = (name: string | undefined): string | null => (name?.endsWith(SUFFIX) ? name.slice(0, -SUFFIX.length) : null)

/** In an old object: frozen for its move, with the alarm it had then. */
export const FROZEN_KEY = 'move:frozen'
/** In a moved object: its entries are in (one transaction with them, so a half copy never counts as moved). */
export const MOVED_KEY = 'move:in'

export type Frozen = { atMs: number; alarmAtMs: number | null }
/** What a frozen object hands its moved twin: every stored entry but the freeze mark, and the alarm it had. */
export type MoveOut = { entries: [string, unknown][]; alarmAtMs: number | null }

/**
 * The calls and alarms running in one object, so a freeze can wait for them: a refresh that started before the freeze
 * lands in storage before the copy is read, never after it.
 */
export class Running {
  #count = 0
  #waiting: (() => void)[] = []
  async around<T>(fn: () => Promise<T>): Promise<T> {
    this.#count++
    try {
      return await fn()
    } finally {
      if (--this.#count === 0) for (const done of this.#waiting.splice(0)) done()
    }
  }
  /** Settles once nothing runs (at once when nothing does). */
  idle(): Promise<void> {
    return this.#count === 0 ? Promise.resolve() : new Promise(done => this.#waiting.push(done))
  }
}

/** The account's SignIn object (or the index's, or code mode's), by the name the hub reaches it by. */
export const signInFor = (env: { SIGNIN: Env['SIGNIN'] }, name: string) => homeObject(env.SIGNIN, movedName(name))
