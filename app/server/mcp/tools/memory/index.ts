// The memory tools (agent-tools "1. Memory", p3-design section 10): search, save, update, forget, list, as the run's
// person. Their names and descriptions are the registry's (server/mcp/registry.ts); their inputs and answers are here.
import { z } from 'zod'
import { MemoryIdSchema } from '../../../../shared/contract/memory.ts'
import { decodeCursor, encodeCursor } from '../../../db/handler-kit.ts'
import { SYSTEM_MEMBER_ID } from '../../../db/ids.ts'
import { readInSlack } from '../../../slack/shared.ts'
import { answer, refusal, tool } from '../../server/tool.ts'
import { safeError } from '../../../safe-error.ts'
import type { InhouseToolName, ToolDeps, ToolHandler, ToolResult, ToolScope } from '../../server/tool.ts'
import { personalDataIn, personalDataRefusal } from './personal-data.ts'
import { memoryNotices } from './notices.ts'
import { memoryStore } from './store.ts'
import type { Fact, Pending, WriteRefusal } from './store.ts'

const memoryId = MemoryIdSchema.describe('The `memory_id` that `memory_search` or `memory_list` returned, like "mem_…".')
const text = z.string().trim().min(1).max(500).describe('The fact in one sentence, at most 500 characters.')

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
/** A fact as the agent reads it: the words that count. A proposal beside them is only in the answer to who made it. */
const shown = (f: Fact) => ({
  memory_id: f.id,
  scope: f.scope,
  text: f.text,
  ...(f.status === 'waiting' ? { waiting_for_admin: true } : {}),
  saved: day(f.createdAtMs),
  ...(day(f.updatedAtMs) !== day(f.createdAtMs) ? { changed: day(f.updatedAtMs) } : {}),
})
const line = (f: Fact) => `- [${f.scope}] ${f.text} (memory_id: ${f.id})`

const NOT_FOUND = (id: string) => refusal('not_found', `No saved fact you can see has memory_id "${id}". Use memory_search to find the fact and its memory_id, then try again.`)
const CONFLICT = refusal('conflict', 'That fact changed while you were working on it. Search for it again and retry with what it says now.')

/** Where an admin approves what waits, newest first: the page the admins' bell opens, as a link the chat draws. It's the app's own page, no web address. */
const TEAM_MEMORY = '[Plugins > Memory](#/memory)'
const SOMEONE_ELSES = refusal('waiting_for_admin', `That fact waits for an admin's OK, so it can't be changed here. Don't save a second one: an admin can reject it in ${TEAM_MEMORY}.`)
/** What to go by while a proposal waits. A routine has no person who told it anything. */
const goBy = (scope: ToolScope) => (scope.memberId === SYSTEM_MEMBER_ID ? '' : ' In this task, go by what the person told you.')
const untilThen = (scope: ToolScope) => `It isn't the team's rule until then.${goBy(scope)}`
const waits = (what: 'fact' | 'proposal', scope: ToolScope) => (what === 'fact' ? SOMEONE_ELSES
  : refusal('waiting_for_admin', `A change to that fact already waits for an admin's OK, so it can't be changed here.${goBy(scope)} An admin decides on it in ${TEAM_MEMORY}.`))
const hasContact = (text: string) => (personalDataIn(text) !== null ? ' It has contact details.' : '')
/** `: "the words"` of an earlier proposal, or that it was to retire the fact. */
const earlier = (p: Pending) => (p.text === null ? ' to retire it' : `: "${p.text}"`)
const replacedBy = (p: Pending | null) => (p === null ? '' : ` It replaces an earlier proposal${earlier(p)}.`)
/** The closest saved facts, so two never say different things about one subject. No score decides: the agent reads them. */
const closestWords = (facts: readonly Fact[]) => (facts.length === 0 ? '' : ` Closest saved facts: ${
  facts.map(f => `"${f.text}" (memory_id: ${f.id}${f.status === 'waiting' ? ', waits for an admin' : ''})`).join('; ')
}. If the new one replaces one of these, change that one with memory_update and take this one back with memory_forget.`)

function refused(r: WriteRefusal, saving = true): ToolResult {
  switch (r.refused) {
    case 'personal_data': return refusal('personal_data', personalDataRefusal(r.kind))
    case 'hidden_character': return refusal('hidden_character', `Not ${saving ? 'saved' : 'changed'}: the text holds a character people can't see, or one that changes how the rest reads. Remove it and try again.`)
    case 'service_person_fact': return refusal('person_scope_in_routine', 'Not saved: a routine runs for nobody in particular, so it can\'t save a "person" fact. Save it with scope "brand" if the whole team should know it, or leave it.')
    case 'learning_off': return saving
      ? refusal('learning_off', 'Not saved: this person turned off "Learn from my tasks" in Plugins > Memory, so don\'t save their preferences. Don\'t save it for the team instead. If they want it saved, they can turn it back on.')
      : refusal('learning_off', 'Not changed: this person turned off "Learn from my tasks" in Plugins > Memory, so don\'t change their saved preferences. If they want that, they can turn it back on.')
    case 'no_member': return refusal('no_member', "Not saved: the person you're helping is no longer on the team.")
  }
}

/** The most facts one search gives. */
const SEARCH_MAX = 20

const storeOf = (deps: ToolDeps) => memoryStore({ db: deps.db })
const bells = (deps: ToolDeps) => memoryNotices({ db: deps.db })
/** Whose saved facts a call reads: the person's with the team's, and the team's alone where others read the chat. */
const readerOf = (scope: ToolScope) => (scope.othersRead ? SYSTEM_MEMBER_ID : scope.memberId)
const hidden = async (scope: ToolScope, deps: ToolDeps, id: string) => scope.othersRead === true && (await storeOf(deps).byId(id))?.scope !== 'brand'
const writerOf = (scope: ToolScope) => ({ memberId: scope.memberId, othersRead: scope.othersRead === true, nowMs: scope.nowMs, requestId: scope.requestId })
/**
 * Who approves what waits, and where: an admin in a chat only they read is told it's theirs to press, on the card right
 * there (`onCard`) or, where no card shows (Slack draws none, or it couldn't be sent), on the page.
 */
async function whoApproves(scope: ToolScope, deps: ToolDeps, onCard: boolean): Promise<string> {
  if (scope.othersRead === true || !(await storeOf(deps).approves(scope.memberId))) return `An admin approves it in ${TEAM_MEMORY}.`
  return onCard && !(await readInSlack(deps.db, scope.chatId))
    ? 'Its card with the Approve button is in this task. Tell the person: "You can approve it on the card here."'
    : `Tell the person: "You can approve it here: ${TEAM_MEMORY}."`
}
/**
 * The proposal's card in the turn that asked for it, in the stored words: also when it waited already, since asking an
 * answer again hides the card the first one showed. The proposal is written already, so a failed hop is logged and never fails the tool.
 * Answers whether the card is there.
 */
async function showCard(f: Fact, scope: ToolScope, deps: ToolDeps): Promise<boolean> {
  if (!deps.ruleCard) return false
  const words = f.pending === null ? { text: f.text } : f.pending.text === null ? { text: f.text, retiring: true as const } : { text: f.pending.text, was: f.text }
  try {
    await deps.ruleCard(scope, { key: f.id, rev: f.rev, ...words })
    return true
  } catch (err) {
    console.error({ event: 'rule_card_failed', memoryId: f.id, error: safeError(err) })
    return false
  }
}
const stillWaits = async (f: Fact, scope: ToolScope, deps: ToolDeps) => `Proposed for the team already (memory_id: ${f.id}). It still waits. ${await whoApproves(scope, deps, await showCard(f, scope, deps))} ${untilThen(scope)}`

/** The memory area's handlers (composed in ../index.ts). */
export const handlers: Partial<Record<InhouseToolName, ToolHandler>> = {
  memory_search: tool({
    input: z.object({
      query: z.string().min(1).max(200).describe('Keywords, or "an exact phrase" in double quotes. Any of the words can match; best matches first.'),
      limit: z.number().int().min(1).max(SEARCH_MAX).default(10).describe('At most this many facts (1 to 20).'),
    }).strict(),
    async call({ query, limit }, scope, deps) {
      // One extra row says whether more match.
      const rows = await storeOf(deps).search(readerOf(scope), query, limit + 1)
      const facts = rows.slice(0, limit)
      if (facts.length === 0) return answer(`Nothing saved matches "${query}". Try other words, or memory_list to look through everything.`, { facts: [] })
      if (rows.length > limit) {
        const wider = limit < SEARCH_MAX ? `narrower words, a higher limit (up to ${SEARCH_MAX}) or memory_list` : 'narrower words or memory_list'
        return answer(`The ${limit === 1 ? 'closest fact' : `${limit} closest facts`}; more match. Use ${wider}.\n${facts.map(line).join('\n')}`, { facts: facts.map(shown), more: true })
      }
      return answer(`${facts.length} saved ${facts.length === 1 ? 'fact matches' : 'facts match'}:\n${facts.map(line).join('\n')}`, { facts: facts.map(shown) })
    },
  }),

  memory_save: tool({
    input: z.object({
      scope: z.enum(['brand', 'person']).describe('"brand": the whole team shares it (proposed: it counts once an admin approves it). "person": the preference of the person you\'re helping (counts at once).'),
      text,
    }).strict(),
    async call({ scope: factScope, text: t }, scope, deps) {
      if (scope.othersRead && factScope === 'person') return refusal('others_read_this_chat', "Not saved: others read this chat, so a fact about one person isn't kept from it. They can tell Inhouse in a direct message. Don't save it for the team instead.")
      const r = await storeOf(deps).save({ ...writerOf(scope), scope: factScope, text: t, chatId: scope.chatId })
      if ('refused' in r) return refused(r)
      if ('duplicate' in r && r.duplicate.status === 'waiting') {
        return answer(await stillWaits(r.duplicate, scope, deps), { fact: shown(r.duplicate), already_saved: true })
      }
      if ('duplicate' in r) return answer(`Already saved, nothing changed (memory_id: ${r.duplicate.id}).`, { fact: shown(r.duplicate), already_saved: true })
      const f = r.saved
      let onCard = false
      if (f.status === 'waiting') {
        await bells(deps).somethingWaits(scope.nowMs)
        onCard = await showCard(f, scope, deps)
      }
      const close = closestWords(await storeOf(deps).closest(scope.othersRead ? null : scope.memberId, f))
      return answer(
        (f.scope === 'brand'
          ? `Proposed for the team (memory_id: ${f.id}).${hasContact(f.text)} ${await whoApproves(scope, deps, onCard)} ${untilThen(scope)}`
          : `Saved (memory_id: ${f.id}). It counts from now, for this person only.`) + close,
        { fact: shown(f) },
      )
    },
  }),

  memory_update: tool({
    input: z.object({ memory_id: memoryId, text }).strict(),
    async call({ memory_id, text: t }, scope, deps) {
      if (await hidden(scope, deps, memory_id)) return NOT_FOUND(memory_id)
      const r = await storeOf(deps).update({ ...writerOf(scope), id: memory_id, text: t })
      if ('refused' in r) return refused(r, false)
      if ('notFound' in r) return NOT_FOUND(memory_id)
      if ('conflict' in r) return CONFLICT
      if ('waitsForAdmin' in r) return waits(r.waitsForAdmin, scope)
      if ('unchanged' in r) {
        if (r.unchanged.status === 'waiting') {
          return answer(await stillWaits(r.unchanged, scope, deps), { fact: shown(r.unchanged) })
        }
        if (r.replaced === null) return answer(`It already says that, nothing changed (memory_id: ${memory_id}).`, { fact: shown(r.unchanged) })
        await bells(deps).settleWaiting(scope.nowMs)
        return answer(`It already says that (memory_id: ${memory_id}), so the earlier proposal is taken back${earlier(r.replaced)}.`, { fact: shown(r.unchanged) })
      }
      if ('proposed' in r) {
        await bells(deps).somethingWaits(scope.nowMs)
        const onCard = await showCard(r.proposed, scope, deps)
        return answer(
          `Proposed (memory_id: ${memory_id}). The approved words still count for the team until an admin agrees: "${r.proposed.text}". ${await whoApproves(scope, deps, onCard)}${goBy(scope)}${replacedBy(r.replaced)}${hasContact(t)}`,
          { fact: { ...shown(r.proposed), proposed: t } },
        )
      }
      const f = r.updated
      const onCard = f.scope === 'brand' && await showCard(f, scope, deps)
      return answer(f.scope === 'person'
        ? `Changed (memory_id: ${f.id}).`
        : `Proposed for the team with the new words (memory_id: ${f.id}). ${await whoApproves(scope, deps, onCard)} ${untilThen(scope)}`, { fact: shown(f) })
    },
  }),

  memory_forget: tool({
    input: z.object({ memory_id: memoryId }).strict(),
    async call({ memory_id }, scope, deps) {
      if (await hidden(scope, deps, memory_id)) return NOT_FOUND(memory_id)
      const r = await storeOf(deps).forget({ ...writerOf(scope), id: memory_id })
      if ('notFound' in r) return NOT_FOUND(memory_id)
      if ('conflict' in r) return CONFLICT
      if ('waitsForAdmin' in r) return waits(r.waitsForAdmin, scope)
      if ('proposed' in r) {
        await bells(deps).somethingWaits(scope.nowMs)
        const onCard = await showCard(r.proposed, scope, deps)
        return answer(
          `Proposed to the admins (memory_id: ${memory_id}). The fact still counts until one agrees.${scope.memberId === SYSTEM_MEMBER_ID ? '' : ' Tell the person so in a few words.'} ${await whoApproves(scope, deps, onCard)}${replacedBy(r.replaced)}`,
          { fact: { ...shown(r.proposed), retiring: true } },
        )
      }
      if ('forgotten' in r) return answer(`Forgotten (memory_id: ${memory_id}).`, { memory_id, forgotten: true })
      await bells(deps).settleWaiting(scope.nowMs)
      return answer(`Withdrawn (memory_id: ${memory_id}). The admins won't be asked.`, { memory_id, forgotten: true })
    },
  }),

  memory_list: tool({
    input: z.object({
      scope: z.enum(['brand', 'person']).optional().describe('Only team facts ("brand") or only this person\'s ("person"). Both when left out.'),
      cursor: z.string().max(64).optional().describe('The `next_cursor` of the previous page.'),
      limit: z.number().int().min(1).max(50).default(20).describe('At most this many facts per page (1 to 50).'),
    }).strict(),
    async call({ scope: only, cursor, limit }, scope, deps) {
      let beforeN: number | null = null
      if (cursor !== undefined) {
        const key = decodeCursor(cursor)
        if (key === null || !/^[1-9]\d{0,15}$/.test(key)) return refusal('invalid_cursor', 'That cursor isn\'t one memory_list gave. Leave `cursor` out to start from the newest.')
        beforeN = Number(key)
      }
      const rows = await storeOf(deps).list(readerOf(scope), { scope: only, beforeN, limit: limit + 1 })
      const facts = rows.slice(0, limit)
      const next = rows.length > limit ? encodeCursor(String(facts[facts.length - 1].n)) : null
      const head = facts.length === 0 ? 'No saved facts.' : `${facts.length} saved ${facts.length === 1 ? 'fact' : 'facts'}, newest first:\n${facts.map(line).join('\n')}`
      return answer(next ? `${head}\nMore: call memory_list with cursor "${next}".` : head, { facts: facts.map(shown), next_cursor: next })
    },
  }),
}
