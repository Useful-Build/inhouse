// The module of what the steps line and the sources row open to (StepsLists.tsx), outside Today's first load: App.tsx
// preloads it at idle, Steps.tsx on a header's hover or focus, and a header opens only once it's here.
import { chunk } from '@/lib/lazy-route'

export const listsChunk = chunk(() => import('./StepsLists'))
