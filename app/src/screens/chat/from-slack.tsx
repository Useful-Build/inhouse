// A task from Slack, as its page needs it at once. What stands in the composer's place (SlackReply.tsx) reads the waiting
// questions, so it loads only for such a task, outside Today's first load.
import { lazy, Suspense } from 'react'
import type { ReactNode } from 'react'
import { agent } from '../../agent'
import { useUi } from '../../state/store'
import { openChatKey } from '../../state/store-types'

const LazyReply = lazy(async () => {
  const m = await import('./SlackReply')
  // A module Vite's preload-error handling left undefined never settles, so the space stays until the reload.
  return m === undefined ? new Promise<never>(() => {}) : { default: m.SlackReply }
})

/** The open task is from Slack, so nothing here may send in it: no Edit, Regenerate, Reply or Try again. */
export const useFromSlack = (): boolean => useUi(s => {
  const id = openChatKey(s, agent.read())
  return id !== null && s.history[id]?.slack !== undefined
})

/** The chat's composer, or for a task from Slack (`slack`: where it is, null while Inhouse doesn't work there) the way on. */
export function AskedHere({ chatId, slack, children }: { chatId: string | null; slack: string | null | undefined; children: ReactNode }) {
  if (chatId === null || slack === undefined) return children
  return <Suspense fallback={<div className="h-12" />}><LazyReply chatId={chatId} slack={slack}>{children}</LazyReply></Suspense>
}
