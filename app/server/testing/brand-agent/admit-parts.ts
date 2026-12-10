// The one check before a model call (admit-model.ts) over the core harness's object, for its tests.
import type { AdmitModelParts } from '../../do/brand-agent/admit-model.ts'
import type { Harness } from './core-harness.ts'

/** What `admitModel` reads, from the harness's own core, rows and clock (the BrandAgent passes its own). */
export const partsOf = (h: Harness): AdmitModelParts => ({
  checkRunToken: (hash, route) => h.core.checkRunToken(hash, route), gate: h.core.gate, sql: h.sql, now: () => h.clock.now,
})

/** The run token hash of a turn's grant (the token itself is never stored). */
export const hashOf = (h: Harness, turnId: string): string =>
  h.sql.exec<{ token_hash: string }>('SELECT token_hash FROM run_tokens WHERE turn_id = ?', turnId).one().token_hash
