// New Task's layout: the centred title over the composer's dock, the sample questions under it. One set of parts for the
// chat screen (Chats.tsx `Thread`) and the shell's frame on a reload, so the frame's title and composer sit where the
// screen's land and the swap moves nothing.
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { ComposerFrame } from '../../components/Composer'
import { PromptBento } from '../../ui/PromptBento'
import { NO_TOOLS } from '../../state/sample-questions'

/** The chat screen's column: New Task scrolls as one page, a chat inside its thread. */
export const threadColumn = (blank: boolean) => cn('relative flex min-h-0 min-w-0 flex-1 flex-col', blank && 'overflow-auto')
/** The composer's dock and its column: on New Task under the title in Today's width, in a chat at the foot. */
export const dockBox = (blank: boolean) => cn('relative z-composer flex-none px-(--app-pad-x)', blank ? 'pt-6' : 'pb-5')
export const dockColumn = (blank: boolean) => cn('relative mx-auto w-full', blank ? 'max-w-today-column' : 'max-w-chat-column')

/**
 * New Task is one group with fixed gaps from the 4px scale (DESIGN_APP.md): the title, 8px, its line, 24px (the dock's
 * `pt-6`), the composer, 20px, the sample questions. The free height splits 2:3 above and below the group, so it rests a
 * little above the middle and the title stays in the cove's light (SkyspaceBackground is fixed to the window's top) at
 * any window height, while the gaps inside never stretch. `children`: the line under the title.
 */
export function NewTaskHead({ children }: { children?: ReactNode }) {
  return (
    <div data-new-task className="flex grow-2 shrink-0 flex-col justify-end px-(--app-pad-x) pt-8">
      <div className="mx-auto flex w-full max-w-today-column flex-col items-center text-center">
        <h2 className="text-3xl leading-title font-medium tracking-title">What should we work on today?</h2>
        {children}
      </div>
    </div>
  )
}

/** Under the composer: the sample questions, 20px below it, then the larger share (3 of 5) of the free height. */
export function NewTaskBelow({ children }: { children: ReactNode }) {
  return (
    <div className="flex grow-3 shrink-0 flex-col px-(--app-pad-x) pt-5 pb-8">
      <div className="mx-auto w-full max-w-today-column">{children}</div>
    </div>
  )
}

/**
 * New Task as it first draws, for the shell's frame on a reload: the title, the empty composer, and the room the sample
 * questions take while the tools are read (the cards themselves held back, as they may change once the tools are in).
 * No draft and no tools: none of the saved session shows until the member is known (state/store-session.ts).
 */
export function NewTaskLoadingPage() {
  return (
    <div className="flex min-h-0 flex-1">
      <div className={threadColumn(true)}>
        <NewTaskHead />
        <div className={dockBox(true)}><div className={dockColumn(true)}><ComposerFrame variant="chat" flex /></div></div>
        <NewTaskBelow>
          <div aria-hidden="true" className="invisible"><PromptBento questions={NO_TOOLS} routine={null} onAsk={() => {}} onRoutine={() => {}} /></div>
        </NewTaskBelow>
      </div>
    </div>
  )
}
