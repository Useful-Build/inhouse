// The chat's status line (U-01, Wasim's pick 2026-12-03). Its words always come from the run: a step's label, the job's
// own line, or a notice that holds the turn back (the budget, a busy runner pool). Before any of those, while the agent
// works, the moving mark with "Thinking…", which is true of every turn. The line goes the moment the answer's own output
// arrives, and a later step brings it back. Never words the run didn't send (W6: no placeholder of ours).
import { NOTICE } from '../../../shared/contract/chat-codes'
import { NOTICE_TEXT } from './notes'
import type { ChatView } from './view'

export const THINKING = 'Thinking…'

/** The status line's words: '' when no line shows (not answering, or the answer is being written). */
export function statusText(answering: boolean, v: ChatView | undefined): string {
  if (!answering || v?.writing) return ''
  if (v?.thinking) return v.thinking
  if (v?.budgetWait) return NOTICE_TEXT[NOTICE.budgetBusy]
  if (v?.notice?.code === NOTICE.poolBusy) return v.notice.text
  return THINKING
}
