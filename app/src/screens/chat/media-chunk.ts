// The pictures and videos under an answer (OutputMedia.tsx) with their grid, one chunk: read at idle (App.tsx), so an
// opened task usually has them at once.
import { chunk } from '@/lib/lazy-route'

export const mediaChunk = chunk(() => import('./OutputMedia'))
