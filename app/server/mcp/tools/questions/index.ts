// The questions tool (agent-tools "3. Questions"): `question_ask`. The question itself is made when
// the runner defers the main agent's lone call (server/questions/ask.ts): the turn ends waiting, and on the person's
// answer the SDK runs this same call again (the same `tool_use_id`), which reads the stored question and returns the
// option the person chose. So this handler never asks: it only reads, by the call's id in its own chat, and one call
// is one question however often it runs. A call that wasn't deferred (beside another call in the same reply, or not
// seen as alone in time) has no question; it is told to ask on its own. Its name and description are the registry's.
// An answer whose task the person stopped or cancelled since isn't given: whichever turn runs the call reads that instead.
// `connect_propose` is the same: its card is made when the call is deferred (only in an Admin's own chat, once for
// each message), and this handler only reads it or says why there is none. It never fetches anything.
import { SYSTEM_MEMBER_ID } from '../../../db/ids.ts'
import { CONNECT, ConnectProposeInputSchema, NOT_NOW, PROPOSAL_REFUSAL_TEXT, activeAdmin, appliedModes, connectedText, proposalName, proposalOf } from '../../../questions/connect.ts'
import { questionStore } from '../../../questions/store.ts'
import { QuestionAskInputSchema, answersOf, connectOf, optionsOf, stepsOf } from '../../../questions/types.ts'
import type { QuestionRow } from '../../../questions/types.ts'
import { answer, refusal, tool } from '../../server/tool.ts'
import type { InhouseToolName, ToolDeps, ToolHandler, ToolResult, ToolScope } from '../../server/tool.ts'

export const ASK_ALONE_TEXT =
  "The question wasn't asked: a question goes to the person only when question_ask is the only tool call in your reply. "
  + 'Call question_ask again on its own, with no other tool call beside it, and nothing after it. The turn then waits, and the '
  + "person's choice comes back as this call's result."
export const EXPIRED_TEXT =
  'Nobody answered within 7 days, so the question was closed. Carry on without the answer if you can, and say what you '
  + "assumed; otherwise stop and say what you'd need. Don't ask it again unless the person brings it up."
export const CLOSED_TEXT =
  'The question was withdrawn before anyone answered it, so there is no answer. Carry on without it, or stop and say what '
  + "you'd need. Don't ask it again unless the person brings it up."
export const OWN_WORDS_TEXT = "The person didn't pick one of your options. They answered in their own words, quoted here exactly:"
export const STOPPED_TEXT =
  'The person answered, then stopped or cancelled the task this was for, so the answer no longer counts. Do nothing more for '
  + 'that task. If you have a newer message from them or other work of your own, carry on with that; otherwise end your reply.'
export const NOT_YET_TEXT = "The question has no answer yet. Don't ask it again: end your reply and say you're waiting for the answer."

export const ADMIN_ONLY_TEXT = "Only an Admin can connect tools. No card was shown: tell the person an Admin can connect it in Plugins > Connectors, and don't propose it again."
export const NOT_IN_ROUTINE_TEXT = "No card was shown: a tool is connected only from an Admin's own chat, never from a routine. Say in your summary that an Admin can connect it in Plugins > Connectors."
export const NOT_SHOWN_TEXT =
  "No card was shown. A connect card shows only when connect_propose is the only tool call in your reply, in an Admin's own chat "
  + "(never a long job), and once for each message the person sends. If it was beside another tool call, call it again on its own; "
  + "otherwise don't call it again for this message, and tell the person an Admin can connect the tool in Plugins > Connectors."

/**
 * A card of several questions, answered: each question with its answer, in order, as data; the words say which answers
 * are the person's own (quoted as JSON, as for one question).
 */
function cardResult(row: QuestionRow, answers: string[]): ToolResult {
  const items = stepsOf(row).map((s, i) => ({ question: s.question, answer: answers[i]!, own_words: !s.options.includes(answers[i]!) }))
  const lines = items.map((it, i) => `${i + 1}. ${JSON.stringify(it.question)}: ${it.own_words ? `in their own words, ${JSON.stringify(it.answer)}` : `chose ${JSON.stringify(it.answer)}`}`)
  return answer(`The person answered your ${items.length} questions:\n${lines.join('\n')}`, { question_id: row.id, state: row.state, answers: items })
}

/**
 * What the call returns for its stored question. An answer that isn't one of the options is the person's own words: said
 * so, and quoted as JSON so its line breaks and quotes can't blur where it ends.
 */
function result(row: QuestionRow): ToolResult {
  const all = answersOf(row)
  if (all !== null && row.steps_json !== null) return cardResult(row, all)
  if (row.answer !== null && !optionsOf(row).includes(row.answer)) {
    return answer(`${OWN_WORDS_TEXT} ${JSON.stringify(row.answer)}`, { question_id: row.id, state: row.state, answer: row.answer, own_words: true })
  }
  const data = { question_id: row.id, state: row.state, answer: row.answer }
  if (row.answer !== null) return answer(`The person chose: "${row.answer}".`, data)
  if (row.state === 'expired') return refusal('question_expired', EXPIRED_TEXT)
  if (row.state === 'closed') return refusal('question_closed', CLOSED_TEXT)
  return refusal('not_answered', NOT_YET_TEXT)
}

/** What a connect card's call returns, once it has its card: what the person chose (what is on, as applied), or why there's no answer. */
async function connectResult(db: D1Database, row: QuestionRow): Promise<ToolResult> {
  const p = connectOf(row)!
  const name = proposalName(p)
  const data = { question_id: row.id, state: row.state, answer: row.answer }
  if (row.answer === CONNECT) return answer(connectedText(name, await appliedModes(db, p, row.connect_who)), data)
  if (row.answer === NOT_NOW) return answer(`The person chose Not now, so ${name} isn't connected. Carry on without it, and don't propose it again in this chat unless they ask.`, data)
  if (row.state === 'expired') return refusal('question_expired', `Nobody answered the connect card within 7 days, so it was closed and nothing was connected. Carry on without ${name}.`)
  if (row.state === 'closed') return refusal('question_closed', `The connect card was withdrawn before anyone answered it, so nothing was connected. Carry on without ${name}.`)
  return refusal('not_answered', "The connect card has no answer yet. Don't propose it again: end your reply and say you're waiting for the person to connect it or choose Not now.")
}

/** The person ended the task since they answered this question. Fails loud when it can't be asked: an answer is never given on a guess. */
async function calledOff(row: QuestionRow, scope: ToolScope, deps: ToolDeps): Promise<boolean> {
  if (row.answer === null) return false
  if (deps.answerStands === undefined) throw new Error('questions: no word on the answer in the MCP deps')
  return !(await deps.answerStands(scope, row.id))
}

export const handlers: Partial<Record<InhouseToolName, ToolHandler>> = {
  question_ask: tool({
    input: QuestionAskInputSchema,
    async call(_args, scope, deps) {
      const row = scope.toolUseId === undefined ? null : await questionStore({ db: deps.db }).byToolUse(scope.chatId, scope.toolUseId)
      if (row === null) return refusal('ask_alone', ASK_ALONE_TEXT)
      return (await calledOff(row, scope, deps)) ? refusal('stopped', STOPPED_TEXT) : result(row)
    },
  }),
  connect_propose: tool({
    input: ConnectProposeInputSchema,
    async call(args, scope, deps) {
      const row = scope.toolUseId === undefined ? null : await questionStore({ db: deps.db }).byToolUse(scope.chatId, scope.toolUseId)
      if (row !== null && row.connect_json !== null) return (await calledOff(row, scope, deps)) ? refusal('stopped', STOPPED_TEXT) : connectResult(deps.db, row)
      // No card: say why, the person's role first (a Member never learns more than that), then the proposal itself.
      if (scope.memberId === SYSTEM_MEMBER_ID) return refusal('not_in_routine', NOT_IN_ROUTINE_TEXT)
      if (!(await activeAdmin(deps.db, scope.memberId))) return refusal('admin_only', ADMIN_ONLY_TEXT)
      const p = proposalOf(args)
      if ('refused' in p) return refusal(p.refused, PROPOSAL_REFUSAL_TEXT[p.refused])
      return refusal('not_shown', NOT_SHOWN_TEXT)
    },
  }),
}
