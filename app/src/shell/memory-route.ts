// Memory was two Settings pages. Their addresses keep opening it: the agent's older answers, saved tasks and notices already
// in the bell all name them.
import type { MemoryOf } from '../state/store-types'

/** Whose memory an old Settings page's id showed, or null for any other id. */
export const memoryOfTab = (tab: string): MemoryOf | null => (tab === 'team-memory' || tab === 'memory' ? 'team' : tab === 'you-memory' ? 'you' : null)
