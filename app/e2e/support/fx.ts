// The spec fixture `fx`: sample names, and seeding, reading back or resetting the app's state, without a spec knowing the
// mock's storage keys or its sample strings. Specs opt in with: import { expect, test } from './support/fx.js'
// `test` is the CSP guard's test (../csp.ts) plus `fx`, so every spec that uses it keeps the guard.
//
// `Fx` below is what a client must provide. clients/mock.ts implements it for the demo.
import type { Page, Response } from '@playwright/test'
import { expect, test as base } from '../csp.js'
import { mockClient } from './clients/mock.js'

export type Theme = 'light' | 'dark'
/** The demo's dot sweep. "When Ava works" is the value an old version saved; the app maps it to "When working". */
export type Ambient = 'Always' | 'Off' | 'When working' | 'When Ava works'

/**
 * Demo-only switches. Nothing here exists outside the mock: a real client refuses a seed that carries `demo`
 * (it throws), so a spec that needs it can't run against the real app by accident.
 */
export type DemoSwitches = {
  /** Default "Off". */
  ambient?: Ambient
  /** Default false. */
  animateMark?: boolean
  /** A brand other than the sample one: its name, and whether the sample's Slack channel shows. */
  brand?: { brandName: string; channels: boolean }
  /** This month's whole spend on its first day, so the Usage chart has one day of data. */
  oneDayMonth?: true
  /** An extra, oldest chat of this many question-and-answer turns, at `#/chats/long-thread` (1 to 1000). */
  longChat?: number
  /** How many messages each of the long chat's answers is (1 to 5; default 1), so its pages can start part way into a turn. */
  longChatParts?: number
}

/** What a spec starts the page with. The demo has no stages since decision A13 (option B), as the product. */
export type Seed = {
  /** A scenario switch ("Normal", "First day", "Loading", "Cap reached", "Tool disconnected"). Default "Normal". */
  scenario?: string
  /** The app's own theme preference (product too), saved before the app loads. */
  theme?: Theme
  /** Seed on the first load of the tab only (a reload keeps what the page saved). Default true. */
  once?: boolean
  demo?: DemoSwitches
}

/** Changes the scenario (and demo switches) on the loads that follow, keeping everything the page saved. */
export type Restage = Pick<Seed, 'scenario' | 'demo'>

/** The demo's saved state, as the app wrote it (or as an earlier version did): a spec passes old values to check they load. */
export type SavedDemo = Record<string, unknown>

/** What the app saved, parsed. A missing entry reads as empty. */
export type Saved = {
  /** The demo's saved state. */
  demo: {
    settings?: Record<string, string>
    chatTitles?: Record<string, string>
    chatPinned?: Record<string, boolean>
    chatDeleted?: Record<string, boolean>
    demoStartedAt?: number
  } & Record<string, unknown>
  /** The demo's run turns: [turn id, info]. */
  runs: [string, { trace: string }][]
  /** The app's saved theme preference. Missing when none is saved (System). */
  theme?: Theme
  /** The app's UI session (open chats, queued messages). */
  session: {
    chats?: Record<string, { extras: { role: string; text?: string; part?: { type: string }; at?: { iso?: string; ms?: number } | string }[] }>
    answering?: string[]
    queued?: Record<string, unknown>
  } & Record<string, unknown>
}

/** The sample data's names, read from the data files so a spec never repeats a sample string it can look up. */
export type Names = {
  brand: string
  user: { id: string; name: string; initials: string; email: string; title: string; role: string }
  people: { id: string; name: string; email: string; role: string }[]
  tools: { connected: string[]; beingConnected: string[]; catalog: { key: string; name: string }[] }
  chats: { id: string; title: string }[]
}

export interface Fx {
  /** Read lazily: seeding never depends on the sample data's shape. */
  readonly names: Names
  /** Starts the page from a clean state (storage cleared) with these settings, before the app loads. One seed per page. */
  seed(s: Seed): Promise<void>
  /** `seed`, plus a saved demo state written under it. Demo-only. One seed per page. */
  seedSaved(s: Seed, saved: SavedDemo): Promise<void>
  /** Changes the scenario on later loads of this page, keeping saved state (a mid-test move to another scenario). */
  restage(s: Restage): Promise<void>
  /** Changes the app's theme on later loads of this page (a mid-test switch), keeping saved state. */
  setTheme(theme: Theme): Promise<void>
  /** What the app has saved, parsed. Call it on a loaded page. */
  saved(): Promise<Saved>
  /**
   * Back to a clean demo: this page's next load starts from nothing, with none of its earlier seeds applied. Navigates
   * the page away (so the app can't write back), clears the saved state, and leaves the page blank: call `open` (or
   * `seed` then `open`) afterwards.
   *
   * Every tab in the context shares one saved state, so the reset wipes it for all of them, and it moves every other
   * tab on the app to about:blank first. Which seeds it switches off is per tab: only this page's. A seed on another
   * tab that hasn't applied yet, or one that applies on every load (`once: false`, `restage`), still applies on that
   * tab's next load, and what it saves is then what every tab loads, this one too.
   *
   * Needs the page on the app or a project baseURL; it throws otherwise.
   */
  reset(): Promise<void>
  /** Opens the app at a route ("#/today"). */
  open(hash?: string): Promise<Response | null>
}

export const test = base.extend<{ fx: Fx }>({
  fx: async ({ page, baseURL }, provide) => { await provide(mockClient(page, baseURL)) },
})

/** An `Fx` for a second tab of the same test (`context.newPage()`). */
export const fxFor = (page: Page, baseURL: string | undefined): Fx => mockClient(page, baseURL)

export { expect }
