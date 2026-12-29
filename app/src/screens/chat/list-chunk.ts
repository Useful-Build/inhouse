// All tasks loads outside Today's first load (scripts/check-bundle.mjs); App reads it ahead at idle.
import { chunk } from '@/lib/lazy-route'

export const chatListChunk = chunk(() => import('./ChatList'))
