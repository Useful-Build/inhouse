// The words Inhouse says in Slack, as Slack blocks. Fixed texts of ours only: nothing a person or a tool wrote goes in one
// without `plain`, which keeps Slack from reading it as a mention, a link or formatting.
import { LAPSE_TEXT } from '../outbox/words.ts'
import { SLACK_PAGE } from './link-page.ts'

/** `text` is what a notification shows; `blocks` are what the thread shows. */
export interface SlackMessage { text: string; blocks: unknown[] }

export const section = (text: string) => ({ type: 'section', text: { type: 'plain_text', text } })
export const linkButton = (text: string, url: string) => ({ type: 'actions', elements: [{ type: 'button', text: { type: 'plain_text', text }, url, action_id: 'open' }] })
/** Words from outside our own fixed texts, for `text` and `mrkdwn`: Slack's three control characters, escaped. */
export const plain = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
export const says = (text: string, ...more: unknown[]): SlackMessage => ({ text: plain(text), blocks: [section(text), ...more] })

export const linkText = (origin: string) => says('Link your Slack account first, so Inhouse knows it’s you. Then ask again.', linkButton('Link Slack', origin + SLACK_PAGE))
export const removedText = (origin: string) => says('You’re not on the team in Inhouse any more. If an Admin adds you back, link Slack again.', linkButton('Link Slack', origin + SLACK_PAGE))
export const guestText = () => says('Inhouse only answers full members of this workspace.')
export const sharedText = () => says('Inhouse doesn’t work in channels shared with another company.')
export const notHereText = (origin: string) => says('Inhouse isn’t on in this channel. An Admin can add it, or you can message Inhouse directly.', linkButton('Open Slack settings', origin + SLACK_PAGE))

export const otherThreadText = () => says('This thread is someone else’s task. Tag Inhouse in a new message to start your own.')
export const emptyText = () => says('What do you need? Write it in the same message as the tag.')
export const missedText = () => says('Inhouse couldn’t get to this one. Ask again.')
export const pausedText = () => says('Inhouse is paused, so it didn’t start on this. An Admin can resume it, then ask again.')
export const busyText = () => says('Too much is waiting right now. Ask again in a few minutes.')
export const modelOffText = () => says('No model is switched on, so Inhouse can’t answer. An Admin can switch one on in Settings.')
export const newThreadText = () => says('This task can’t go on. Tag Inhouse in a new message to start another.')
export const answerInAppText = (origin: string, chatId: string) => says('This question is answered in Inhouse.', openTask(origin, chatId))
export const answerInWordsText = () => says('Write your answer in the thread.')
export const filesWithAnswerText = () => says('Files aren’t read with an answer. Send them again in your next message.')
export const filesLeftText = (names: readonly string[]) => says(`Couldn’t read ${names.join(', ').slice(0, 500)}. It’s too big, or not a kind Inhouse reads.`)
export const tooLongText = () => says('That message is too long. Put it in a file and attach it.')
export const longAnswerText = () => says('That answer is too long. Keep it under 1,000 characters.')

export const answerInAppOnlyText = (origin: string, chatId: string) => says('This one is approved in Inhouse, where you see the whole card.', openTask(origin, chatId))
export const notYoursText = () => says('Only the person who asked can answer this one.')
export const adminsOnlyText = () => says('Only an Admin can answer this one.')
export const changedText = () => says('This card changed before your answer reached it. Read it again, then answer.')
export const expiredText = () => says('This card has expired, so nothing was sent.')
export const noteTooLateText = () => says('This card was answered before your change reached it. Write the change here in the thread instead.')
export const overLimitText = (detail = LAPSE_TEXT.over_limit) => says(detail)
export const pausedAnswerText = () => says('Inhouse is paused, so nothing was approved. An Admin can resume it.')
export const fixedText = () => says('This one is fixed already.')
export const notOnTodayText = (origin: string) => says('This one isn’t on Today any more.', openToday(origin))
export const lookedText = (who: string, origin: string) => says(`${who} had this one looked into already. Today says what came of it.`, openToday(origin))
export const fixElsewhereText = (origin: string) => says('Inhouse couldn’t start this fix here. Today says where it is.', openToday(origin))
export const takenText = (who: string) => says(`${who} is on this one already.`)
export const yourFixText = (origin: string, chatId: string) => says('You’ve started this one already.', openTask(origin, chatId))
export const setupFirstText = (step: string, origin: string) => says(step, openToday(origin))
export const fixPausedText = () => says('Inhouse is paused, so it didn’t start on this. An Admin can resume it, then press again.')
export const fixText = (who: string, problem: string) => says(`${who} started this fix: ${problem}`)
export const pressAgainText = () => says('That didn’t reach Inhouse. Press it again.')

export const openToday = (origin: string) => linkButton('Open Today', `${origin}/`)
/** The task's page: the app reads the part after `#`. */
export const taskUrl = (origin: string, chatId: string) => `${origin}/#/chats/${encodeURIComponent(chatId)}`
export const taskLine = (origin: string, chatId: string) => ({ type: 'context', elements: [{ type: 'mrkdwn', text: `<${taskUrl(origin, chatId)}|Open the task in Inhouse>` }] })
export const openTask = (origin: string, chatId: string) => linkButton('Open in Inhouse', taskUrl(origin, chatId))
export const lostText = (origin: string, chatId: string) => says('Slack didn’t take the answer. It’s in Inhouse.', openTask(origin, chatId))
export const filesRefusedText = (names: readonly string[], origin: string, chatId: string) => says(`Slack didn’t take ${names.join(', ').slice(0, 500)}. You’ll find ${names.length === 1 ? 'it' : 'them'} in Inhouse.`, openTask(origin, chatId))
/** Files the agent made that Inhouse didn't keep; `more` counts those past the ones named. */
export const notSavedText = (names: readonly string[], more: number) => {
  const named = names.slice(0, 10), rest = names.length - named.length + more
  const one = names.length + more === 1
  return `Inhouse couldn’t save ${named.join(', ').slice(0, 500)}${rest > 0 ? ` and ${rest} more` : ''}, so ${one ? 'it isn’t' : 'they aren’t'} here. The task in Inhouse says why.`
}
export const workingText = (origin: string, chatId: string) => says('Working on it.', taskLine(origin, chatId))
