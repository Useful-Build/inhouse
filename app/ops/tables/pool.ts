// The runner pool's registry entry. The Runner keeps nothing, which isn't a retention class: `config` with no person key
// is the nearest (kept while the deployment lives, nothing to remove for a person).
import type { TableEntry } from './types.ts'

export const poolTables: readonly TableEntry[] = [
  { kind: 'do', name: 'Runner', retention: 'config', personKeys: [], export: false },
]
