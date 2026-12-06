// The installed packs' health signals. Read only by ops/signals/index.ts, which spreads them in the
// place the privacy signals held.
import type { Signal } from '../ops/signals/types.ts'
import { privacySignals } from './ecommerce-shopify/privacy/signal.ts'

export const PACK_SIGNALS: readonly Signal[] = [...privacySignals]
