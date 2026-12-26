// What differs on the product from the demo, kept as plain functions so each decision has a test. `demo` is `demo !== null`, `product` its opposite.
import type { ResourceStatus } from '../../shared/contract/common'
import type { Can } from '../agent/types'

/** Usage screen state: error renders LoadError, product loading waits instead of showing empty $0 cards, demo keeps its Loading scenario layout. */
export const usageView = (demo: boolean, s: Pick<ResourceStatus, 'status'>): 'error' | 'loading' | 'ready' =>
  s.status === 'error' ? 'error' : !demo && s.status === 'loading' ? 'loading' : 'ready'

/**
 * Whether the Pause or Resume button shows (Settings and the top bar): the `editBrandSettings` key, as for the Spending cap
 * (access-matrix rows 36 and 37 share its class and allow list). With no `me()` yet the demo allows it and the product doesn't.
 * Kept here, not in settings/allowance.ts, so the top bar doesn't pull the settings table into the initial bundle.
 */
export const mayPause = (can: Can | undefined, failClosed = false): boolean => (can ? can.editBrandSettings : !failClosed)
