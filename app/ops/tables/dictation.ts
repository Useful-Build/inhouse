// Dictation's registry entry (0897_dictation_uses.sql): one row per transcription, who, when and audio seconds. It holds no
// audio and no text. It is the member's rate limit and a usage figure, so it goes with the retention period and the person.
import type { TableEntry } from './types.ts'

export const dictationTables: readonly TableEntry[] = [
  // The speech model browsers download (server/dictation/model.ts): an app file, the same for every brand, with nothing of anyone's.
  { kind: 'r2', name: 'dictation-model/', retention: 'config', personKeys: [], export: false },
  { kind: 'd1', name: 'dictation_uses', retention: 'retention_period', personKeys: ['member_id'], export: false },
]
