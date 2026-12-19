// New Task's layout: the centred title over the composer's dock, the ideas under it. One set of parts for the chat
// screen (Chats.tsx `Thread`) and the shell's frame on a reload, so the frame's title and composer sit where the
// screen's land and the swap moves nothing. On a computer (`fan`) the page is the approved board's (NewTaskFinal): an
// 880px column, the card fan under the composer, the group centred; the phone keeps its stacked cards (decision 0031).
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { ComposerFrame, PHONE_QUERY } from '../../components/Composer'
import { PromptBento } from '../../ui/PromptBento'
import { NO_TOOLS } from '../../state/sample-questions'
import { FanSlots } from './fan-slots'

/** The chat screen's column: New Task scrolls as one page, a chat inside its thread. The fan spreads past the column, never into a sideways scroll. */
export const threadColumn = (blank: boolean, fan = false) => cn('relative flex min-h-0 min-w-0 flex-1 flex-col', blank && 'overflow-auto', fan && 'overflow-x-hidden')
/** The composer's dock and its column: on New Task under the title (26px under its line beside the fan), in a chat at the foot. */
export const dockBox = (blank: boolean, fan = false) => cn('relative z-composer flex-none px-(--app-pad-x)', blank ? (fan ? 'pt-6.5' : 'pt-6') : 'pb-5')
/** The composer's dock column: one width everywhere (--app-composer-width), under the chat's wider message column. */
export const dockColumn = () => 'relative mx-auto w-full max-w-composer'

/**
 * New Task is one group with fixed gaps: on the phone the title, 8px, its line, 24px (the dock's `pt-6`), the composer,
 * 20px, the sample questions, the free height split 2:3 above and below. Beside the fan, the board's: the title, 12px,
 * its line, 26px, the composer, 22px, the label row, the fan and the hint line, centred in the room under the top bar
 * as the board centres it under its 38px header (the extra 60px at the foot). `children`: the line under the title.
 */
export function NewTaskHead({ children, fan = false }: { children?: ReactNode; fan?: boolean }) {
  return (
    <div data-new-task className={cn('flex shrink-0 flex-col justify-end px-(--app-pad-x) pt-8', fan ? 'grow' : 'grow-2')}>
      <div className={cn('mx-auto flex w-full flex-col items-center text-center', fan ? 'max-w-chat-column' : 'max-w-today-column')}>
        <h2 className={cn('text-3xl font-medium', fan ? 'leading-heading tracking-ask' : 'leading-title tracking-title')}>What should we work on today?</h2>
        {children}
      </div>
    </div>
  )
}

/** Under the composer: on the phone the sample questions, 20px below it; beside the fan the ideas, 22px below it. */
export function NewTaskBelow({ children, fan = false }: { children: ReactNode; fan?: boolean }) {
  return (
    <div className={cn('flex shrink-0 flex-col px-(--app-pad-x)', fan ? 'grow pt-5.5 pb-23' : 'grow-3 pt-5 pb-8')}>
      <div className={cn('mx-auto w-full', fan ? 'max-w-chat-column' : 'max-w-today-column')}>{children}</div>
    </div>
  )
}

/** The line under the title with no claim yet (the tools are being read): its height kept, so the composer stays put when it comes. */
export const NoLineYet = () => <p aria-hidden="true" className="invisible mt-3 text-md">{'\u00a0'}</p>

/**
 * New Task as it first draws, for the shell's frame on a reload: the title, the empty composer, and the room the ideas
 * take while the tools are read (empty card slots on a computer; on the phone the sample cards' room, held back, as
 * they may change once the tools are in). No draft and no tools: none of the saved session shows until the member is
 * known (state/store-session.ts).
 */
export function NewTaskLoadingPage() {
  const fan = !window.matchMedia(PHONE_QUERY).matches
  return (
    <div className="flex min-h-0 flex-1">
      <div className={threadColumn(true, fan)}>
        <NewTaskHead fan={fan}>{fan && <NoLineYet />}</NewTaskHead>
        <div className={dockBox(true, fan)}><div className={dockColumn()}><ComposerFrame variant="chat" flex /></div></div>
        <NewTaskBelow fan={fan}>
          {fan
            ? <FanSlots />
            : <div aria-hidden="true" className="invisible"><PromptBento questions={NO_TOOLS} routine={null} onAsk={() => {}} onRoutine={() => {}} /></div>}
        </NewTaskBelow>
      </div>
    </div>
  )
}
