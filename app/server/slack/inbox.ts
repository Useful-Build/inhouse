// What Inhouse does with a delivery from Slack, after it's kept (webhooks.ts). Who is asking is settled here first, every
// time: a full member of the brand's own workspace, whose Slack account a signed-in person linked. Anyone else gets a short
// private answer or none, and nothing they wrote goes further. Then the ask is a turn in the thread's task, which is its
// starter's alone: the same admission, limits and tools as a message in the app.
import { SendTurnInputSchema } from '../../shared/contract/runs.ts'
import type { MemberRole } from '../../shared/contract/members.ts'
import type { SendTurnInput, SendTurnResult } from '../../shared/contract/runs.ts'
import { QUESTION_ANSWER_MAX_CHARS, ownWords } from '../../shared/question-answers.ts'
import { inputName } from '../api/attachments.ts'
import { ensureChat } from '../db/chats.ts'
import { openStores } from '../db/stores.ts'
import type { Stores } from '../db/stores.ts'
import { brandAgent } from '../do/brand-agent/client.ts'
import type { Refusal, SubmitTurn } from '../do/brand-agent/ports.ts'
import { answerQuestion } from '../questions/flow.ts'
import type { QuestionAgent } from '../questions/flow.ts'
import { isChoiceCard, stepsOf } from '../questions/types.ts'
import { submitSettings } from '../routines/brand.ts'
import { hashId } from '../routines/keys.ts'
import { safeError } from '../safe-error.ts'
import { slackBotOf } from './bot.ts'
import { AskSchema } from './event.ts'
import type { Ask } from './event.ts'
import * as words from './messages.ts'
import type { SlackMessage } from './messages.ts'
import { mentioned, plainAsk } from './read.ts'
import { must, Refused, TryAgain } from './outcome.ts'
import { say, takeBackWorking, WORKING } from './say.ts'
import type { SayDeps } from './say.ts'
import type { SlackThread, Workspace } from './store.ts'

export interface SlackAgent { submit(turn: SubmitTurn): Promise<SendTurnResult | Refusal>; questions: QuestionAgent }
export interface InboxDeps extends SayDeps { db: D1Database; files: Pick<Stores['files'], 'saveInput'>; questions: Stores['questions']; agent: SlackAgent; requestId: string }

export function inboxDeps(env: Pick<Env, 'DB' | 'FILES' | 'AUDIT_HASH_KEY' | 'HUB_DELIVERY' | 'BRAND_AGENT'>, requestId: string): InboxDeps {
  const stores = openStores(env)
  const agent = brandAgent(env)
  return {
    db: env.DB, store: stores.slack, files: stores.files, questions: stores.questions, bot: slackBotOf(env, requestId), requestId, now: Date.now,
    agent: {
      submit: turn => agent.submitTurn(turn),
      questions: { waits: ids => agent.questionWaits(ids), resume: (chatId, questionId) => agent.questionResume(chatId, questionId) },
    },
  }
}

/** The most one file from Slack may weigh: what one call between our Workers carries, with room to spare. */
export const SLACK_FILE_MAX = 25 * 1024 * 1024
const FILES_MAX = 10
const QUOTE_MAX = 4000
const NAMES_MAX = 20

/** Deals with one kept delivery. It never throws: what may pass leaves the delivery to be taken again, and Slack's plain no ends it. */
export async function dealWith(d: InboxDeps, key: string): Promise<void> {
  try {
    const payload = await d.store.claim(key, d.now())
    if (payload === null) return
    try {
      await takeAsk(d, key, AskSchema.parse(payload))
    } catch (err) {
      if (!(err instanceof Refused)) throw err
      console.error({ event: 'slack_refused', requestId: d.requestId, key, error: safeError(err) })
    }
    await d.store.done(key, d.now())
  } catch (err) {
    console.error({ event: 'slack_delivery_failed', requestId: d.requestId, key, error: safeError(err) })
  }
}

/** A delivery that failed for too long: whoever asked is told, if Slack can be reached at all, and it's over. */
export async function giveUp(d: InboxDeps, key: string): Promise<void> {
  const payload = await d.store.claim(key, d.now())
  if (payload === null) return
  console.error({ event: 'slack_delivery_dropped', requestId: d.requestId, key })
  await d.store.done(key, d.now())
  const ask = AskSchema.parse(payload)
  const tell = async () => {
    const thread = await d.store.threadAt(ask.channelId, ask.threadTs)
    if (thread !== null) await takeBackWorking(d, thread, p => p.key === WORKING + ask.ts && p.turnId === null)
    await privately(d, ask, words.missedText())
  }
  await tell().catch((err: unknown) => console.error({ event: 'slack_refused', requestId: d.requestId, key, error: safeError(err) }))
}

/** Where someone wrote or pressed something in Slack. */
export type Spot = Pick<Ask, 'channelId' | 'dm' | 'shared' | 'userId' | 'ts' | 'threadTs'>

/** The person a Slack account is, here and now. Null for anyone Inhouse doesn't act for: they've been told, or there's no one to tell. */
export async function whoIs(d: Pick<InboxDeps, 'bot' | 'store'>, on: Workspace, channels: readonly { id: string }[], at: Spot): Promise<{ memberId: string; role: MemberRole } | null> {
  const no = async (message: SlackMessage) => { await privately(d, at, message); return null }
  // The channel is read each time: one that was picked may have been made private or shared since.
  const [found, room] = await Promise.all([d.bot('person', { userId: at.userId }), at.dm ? null : d.bot('channel', { channelId: at.channelId })])
  const who = must(found)
  if (who.kind === 'guest') return no(words.guestText())
  if (who.kind !== 'member') return null
  const person = await d.store.personFor(on.teamId, at.userId)
  if (person === null) return no(words.linkText(on.origin))
  if (room !== null) {
    const channel = must(room)
    if (at.shared || channel.shared) return no(words.sharedText())
    if (channel.private || channel.archived || !channels.some(c => c.id === at.channelId)) return no(words.notHereText(on.origin))
  }
  return person
}

/** A delivery that asks; any other is the id of the question it answers. */
const A_TURN = 'turn'
async function takeAsk(d: InboxDeps, delivery: string, ask: Ask): Promise<void> {
  const setup = await d.store.setup()
  const { on } = setup
  if (on === null) return
  const [person, thread] = await Promise.all([whoIs(d, on, setup.channels, ask), d.store.threadAt(ask.channelId, ask.threadTs)])
  if (person === null) return
  if (thread !== null && thread.ownerId !== person.memberId) return privately(d, ask, words.otherThreadText())
  const names = await namesOf(d, mentioned(ask.text))
  const text = plainAsk(ask.text, names)
  if (text === '' && ask.fileIds.length === 0) return privately(d, ask, words.emptyText())
  const t = thread ?? await startThread(d, ask, person.memberId, text)
  const waits = thread === null ? null : (await d.agent.questions.waits([t.chatId]))[t.chatId] ?? null
  // Settled once, before anything is done with it: by a retry the task may have asked something, or have its answer.
  const became = await d.store.becomes(delivery, waits ?? A_TURN)
  if (became !== A_TURN) {
    if (await answered(d, on, ask, t, person, text, became)) return
    await d.store.becomes(delivery, A_TURN, true)
  }
  await startTurn(d, on, ask, t, text)
}

/** One thread, one task: its id comes from the thread, so a repeat or a race makes no second one. */
async function startThread(d: InboxDeps, ask: Ask, ownerId: string, text: string): Promise<SlackThread> {
  const t: SlackThread = { chatId: await hashId('slack_', `${ask.channelId}:${ask.threadTs}`), ownerId, channelId: ask.channelId, threadTs: ask.threadTs, askedTs: ask.ts, shared: !ask.dm, deleted: false }
  await ensureChat(d.db, { id: t.chatId, ownerId, title: text.replace(/\s+/g, ' ').slice(0, 80) || 'A file from Slack' }, d.now())
  await d.store.track(t, d.now())
  return t
}

async function startTurn(d: InboxDeps, on: Workspace, ask: Ask, t: SlackThread, text: string): Promise<void> {
  const key = WORKING + ask.ts
  await say(d, t, { key, turnId: null }, words.workingText(on.origin, t.chatId))
  const settings = await submitSettings(d.db)
  if ('refused' in settings) return stopBefore(d, ask, t, words.modelOffText())
  const [quote, files] = await Promise.all([saidBefore(d, on, ask, t.askedTs === ask.ts), takeFiles(d, ask, t)])
  const input = SendTurnInputSchema.safeParse({
    clientTurnKey: `slack_${ask.ts.replace('.', '_')}`, text: text === '' ? 'Look at the attached file.' : text, ...(quote === '' ? {} : { quote }),
    model: settings.pickerId, attachments: files.kept,
  })
  if (!input.success) return stopBefore(d, ask, t, words.tooLongText())
  const sent = await d.agent.submit({ chatId: t.chatId, input: input.data, by: { kind: 'person', memberId: t.ownerId }, ...settings, requestId: d.requestId })
  if (!('refused' in sent)) await d.store.postIsFor(key, sent.turnId)
  else {
    const { reason } = sent.refused
    // A deploy under way, or a question that came up just now: taken again in a moment.
    if (reason === 'draining' || reason === 'waiting_answer') throw new TryAgain(reason)
    // This message's turn went out before, on a try that stopped after it.
    if (reason !== 'key_reused') return stopBefore(d, ask, t, reason === 'paused' ? words.pausedText() : reason === 'queue_full' ? words.busyText() : words.newThreadText())
  }
  if (files.left.length > 0) await privately(d, ask, words.filesLeftText(files.left))
}

async function stopBefore(d: InboxDeps, ask: Ask, t: SlackThread, message: SlackMessage): Promise<void> {
  await takeBackWorking(d, t, p => p.key === WORKING + ask.ts)
  await privately(d, ask, message)
}

/** This message is the answer to the question `id`, which the task waits on. False when it waits no longer, for some other reason than this answer. */
async function answered(d: InboxDeps, on: Workspace, ask: Ask, t: SlackThread, person: { memberId: string; role: 'member' | 'admin' }, text: string, id: string): Promise<boolean> {
  const q = await d.questions.get(id)
  // The turn has stopped to ask, and its question is still on its way to the table.
  if (q === null) throw new TryAgain('question')
  if (isChoiceCard(q)) return privately(d, ask, words.answerInAppText(on.origin, t.chatId)).then(() => true)
  const reply = ownWords(text)
  if (reply === '' || reply.length > QUESTION_ANSWER_MAX_CHARS) return privately(d, ask, reply === '' ? words.answerInWordsText() : words.longAnswerText()).then(() => true)
  const steps = stepsOf(q)
  const { options } = steps[0]!
  const option = options[Number(reply) - 1] ?? options.find(o => o.toLowerCase() === reply.toLowerCase())
  // One reply answers a card of several questions: the agent reads the same words under each.
  const answer = steps.length > 1 ? { answers: steps.map(() => ({ text: reply })) } : option === undefined ? { text: reply } : { choice: option }
  const key = WORKING + ask.ts
  await say(d, t, { key, turnId: null }, words.workingText(on.origin, t.chatId))
  const agent: QuestionAgent = {
    waits: ids => d.agent.questions.waits(ids),
    async resume(chatId, questionId) {
      const r = await d.agent.questions.resume(chatId, questionId)
      if (!('refused' in r)) await d.store.postIsFor(key, r.turnId)
      return r
    },
  }
  const out = await answerQuestion(d.questions, agent, { id, answer, viewer: person, at: { actorId: person.memberId, requestId: d.requestId, nowMs: d.now() } })
  if ('unavailable' in out) throw new TryAgain('question')
  if ('refused' in out) return false
  if (ask.fileIds.length > 0) await privately(d, ask, words.filesWithAnswerText())
  return true
}

/** What others said in the thread that the task hasn't seen: all of it before the first ask, then what came since. */
async function saidBefore(d: InboxDeps, on: Workspace, ask: Ask, first: boolean): Promise<string> {
  if (ask.dm || ask.threadTs === ask.ts) return ''
  const { messages } = must(await d.bot('thread', { channelId: ask.channelId, threadTs: ask.threadTs, beforeTs: ask.ts }))
  const seen = first ? -1 : messages.findLastIndex(m => m.userId === on.botUserId || m.userId === ask.userId)
  const unseen = messages.slice(seen + 1).filter(m => m.text !== '' && m.userId !== on.botUserId)
  if (unseen.length === 0) return ''
  const names = await namesOf(d, unseen.flatMap(m => [...(m.userId === null ? [] : [m.userId]), ...mentioned(m.text)]))
  const lines = unseen.map(m => `${(m.userId === null ? undefined : names.get(m.userId)) ?? 'Someone'}: ${plainAsk(m.text, names)}`)
  const head = 'Said earlier in this Slack thread:\n'
  while (lines.length > 1 && head.length + lines.join('\n').length > QUOTE_MAX) lines.shift()
  return (head + lines.join('\n')).slice(0, QUOTE_MAX)
}

/** Names to read a message by, as Slack shows them: never who someone is. */
async function namesOf(d: InboxDeps, ids: readonly string[]): Promise<Map<string, string>> {
  const all = await Promise.all([...new Set(ids)].slice(0, NAMES_MAX).map(async id => [id, await d.bot('person', { userId: id })] as const))
  return new Map(all.flatMap(([id, r]) => (r.ok ? [[id, r.value.name] as const] : [])))
}

/** The message's own files, as the task's attachments; `left` names the ones that can't be. */
async function takeFiles(d: InboxDeps, ask: Ask, t: SlackThread): Promise<{ kept: SendTurnInput['attachments']; left: string[] }> {
  const kept: SendTurnInput['attachments'] = [], left: string[] = []
  for (const [i, fileId] of ask.fileIds.entries()) {
    const r = i < FILES_MAX ? await d.bot('readFile', { fileId, maxBytes: SLACK_FILE_MAX }) : null
    if (r === null || (!r.ok && ['result_too_large', 'upstream_rejected'].includes(r.error.code))) {
      left.push(`file ${i + 1}`)
      continue
    }
    const { name: given, bytes } = must(r)
    const name = inputName(given)
    const saved = name === null ? { refused: 'name' } : await d.files.saveInput({
      chatId: t.chatId, name, createdBy: t.ownerId, nowMs: d.now(),
      request: new Request('https://slack.invalid/', { method: 'POST', body: bytes, headers: { 'Content-Length': String(bytes.byteLength) } }),
    })
    if ('refused' in saved) left.push(given)
    else kept.push({ fileId: saved.id, name: saved.name })
  }
  return { kept, left }
}

/** Seen by the person who wrote and no one else. In a DM an ordinary message already is. */
export async function privately(d: Pick<InboxDeps, 'bot'>, ask: Spot, message: SlackMessage): Promise<void> {
  const threadTs = ask.threadTs === ask.ts ? undefined : ask.threadTs
  must(ask.dm ? await d.bot('post', { channelId: ask.channelId, threadTs, ...message })
    : await d.bot('whisper', { channelId: ask.channelId, userId: ask.userId, threadTs, ...message }))
}
