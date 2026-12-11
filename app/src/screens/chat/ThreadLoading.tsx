// The thread's skeleton while a chat's history is read: a question and an answer's worth of quiet blocks where the rows
// will be. One component for the chat screen (Chats.tsx) and the shell's frame on a reload (shell/NotConnected.tsx), so
// the frame's skeleton sits exactly where the chat screen's does and the swap moves nothing.
import { useRef } from 'react'
import { Skeleton } from '@/components/ui/skeleton'
import { ThreadScroller, ThreadViewport } from '../../ui/agent/thread'

/**
 * The skeleton blocks, with a hidden status line a screen reader hears once. Goes in the thread's column. The thread's own
 * rhythm, so the swap to rows moves little: a question, its answer's steps line, three lines of text.
 */
export function ThreadLoading() {
  return (
    <div role="status" data-chat-loading className="mt-4 flex flex-col">
      <span className="sr-only">Loading this task</span>
      <Skeleton aria-hidden="true" className="h-10 w-2/5 animate-none self-end rounded-2xl" />
      <Skeleton aria-hidden="true" className="mt-5.5 h-4 w-28 animate-none rounded-md" />
      <div aria-hidden="true" className="mt-3.5 flex flex-col gap-2.5 rounded-3xl bg-card px-5 py-4">
        <Skeleton className="h-4 w-full animate-none rounded-md" />
        <Skeleton className="h-4 w-11/12 animate-none rounded-md" />
        <Skeleton className="h-4 w-3/5 animate-none rounded-md" />
      </div>
    </div>
  )
}

/**
 * A chat's page holding only the skeleton, in the chat screen's own frame (its scroller and column, Chats.tsx `Thread`):
 * what the shell's frame shows for a chat named by the address before the app knows who is signed in. No composer, no
 * draft and no title: none of the saved session shows until the member is known (state/store-session.ts).
 */
export function ChatLoadingPage() {
  const viewport = useRef<HTMLDivElement>(null)
  return (
    <div className="flex min-h-0 flex-1">
      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <ThreadScroller hold={false} viewport={viewport} className="min-h-0 flex-1">
          <ThreadViewport ref={viewport} className="px-(--app-pad-x)">
            <div className="mx-auto flex w-full max-w-chat-column flex-col pt-2">
              <ThreadLoading />
            </div>
          </ThreadViewport>
        </ThreadScroller>
      </div>
    </div>
  )
}
