// A task from Slack is asked there, never here: its answers go to the thread, so what someone typed here would be answered
// where others read it. A question the composer asks is still answered here.
import type { ReactNode } from 'react'
import { agent } from '../../agent'
import { useUi } from '../../state/store'
import { openChatKey } from '../../state/store-types'
import { Button, Icon } from '../../ui'
import { composerQuestion, useWaitingQuestions } from './waiting-questions'

/** The open task is from Slack, so nothing here may send in it: no Edit, Regenerate, Reply or Try again. */
export const useFromSlack = (): boolean => useUi(s => {
  const id = openChatKey(s, agent.read())
  return id !== null && s.history[id]?.slack !== undefined
})

/** The chat's composer, or for a task from Slack (`slack`: where it is, null while Inhouse doesn't work there) the way on. */
export function AskedHere({ chatId, slack, children }: { chatId: string | null; slack: string | null | undefined; children: ReactNode }) {
  const questions = useWaitingQuestions()
  const newChat = useUi(s => s.newChat)
  if (chatId === null || slack === undefined || composerQuestion(questions, chatId) !== null) return children
  return (
    <div data-slack-reply className="flex items-center gap-2 rounded-xl bg-accent px-3 py-2 text-sm text-foreground-3">
      <Icon name="info" size={16} className="flex-none" />
      <span className="min-w-0 flex-1">{slack === null ? "This task is from Slack, and Inhouse isn't on there now. Start a new task to go on." : 'This task is in Slack. Reply in its thread there.'}</span>
      {slack === null ? <Button variant="soft" size="sm" onClick={() => newChat()}>New task</Button>
        : <Button variant="soft" size="sm" onClick={() => window.open(slack, '_blank', 'noopener')}>Open Slack</Button>}
    </div>
  )
}
