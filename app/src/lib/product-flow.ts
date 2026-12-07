// What differs on the product from the demo, kept as plain functions so each decision has a test (the repo has no DOM test setup). `demo` is `demo !== null`, `product` its opposite.
import type { ResourceStatus } from '../../shared/contract/common'
import type { Can } from '../agent/types'

/** Chat export in the top-bar menu: demo only while product has no export endpoint. */
export const showChatExport = (demo: boolean): boolean => demo
/** Unwired composer stubs (Google Drive, page screenshot): demo only. Dictate is wired in both builds (route 173; the demo answers a sample sentence). */
export const showComposerDemoStubs = (demo: boolean): boolean => demo
/** Account menu's Help and guides entry: demo only (guide entries are empty in product). */
export const showHelpAndGuides = (demo: boolean): boolean => demo
/** Per-message Delete and Good/Bad answer controls: demo only (local-only until backed by routes). */
export const showLocalAnswerControls = (demo: boolean): boolean => demo

/** An answer's "Send to <channel>" item: demo only (the product has no send to a channel yet; it was a locked stub there). */
export const showSendToChannel = (demo: boolean): boolean => demo

/** Usage screen state: error renders LoadError, product loading waits instead of showing empty $0 cards, demo keeps its Loading scenario layout. */
export const usageView = (demo: boolean, s: Pick<ResourceStatus, 'status'>): 'error' | 'loading' | 'ready' =>
  s.status === 'error' ? 'error' : !demo && s.status === 'loading' ? 'loading' : 'ready'

/**
 * Whether the Pause or Resume button shows (Settings and the top bar): the `editBrandSettings` key, as for the Spending cap
 * (access-matrix rows 36 and 37 share its class and allow list). With no `me()` yet the demo allows it and the product doesn't.
 * Kept here, not in settings/allowance.ts, so the top bar doesn't pull the settings table into the initial bundle.
 */
export const mayPause = (can: Can | undefined, failClosed = false): boolean => (can ? can.editBrandSettings : !failClosed)
