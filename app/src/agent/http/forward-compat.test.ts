// Forward-compatibility guardrail for client-side HTTP response schemas and socket events.
// Open browser tabs only reload when a chunk fails to load, so a rolling deploy that adds a new field or a new
// message part type must not crash client response parsing.
//  1. Every schema in ANSWERS is inspected for strict objects (`z.strictObject` / `.strict()`), pinned to a
//     shrinking allowlist of pre-existing schemas so no new response schema ships strict.
//  2. Chat page and live socket events degrade unknown future message part types to `{ type: 'unknown' }`.
//  3. Lenient response schemas strip unknown additive fields from newer server builds instead of rejecting them.
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { ANSWERS, SOCKET } from './schemas'

/** Recursively collects dotted paths of any Zod v4 strict object (`catchall.type === 'never'`) inside `schema`. */
export function findStrictObjects(schema: unknown, path: string, seen = new Set<unknown>(), out: string[] = []): string[] {
  if (!schema || typeof schema !== 'object' || seen.has(schema)) return out
  seen.add(schema)
  const s = schema as { _zod?: { def?: Record<string, unknown> }; def?: Record<string, unknown> }
  const def = s._zod?.def ?? s.def
  if (!def || typeof def !== 'object') return out
  const catchall = def.catchall as { _zod?: { def?: { type?: string } }; def?: { type?: string } } | undefined
  if (def.type === 'object' && (catchall?._zod?.def?.type === 'never' || catchall?.def?.type === 'never')) {
    out.push(path)
  }
  if (def.shape && typeof def.shape === 'object') {
    for (const [k, v] of Object.entries(def.shape as Record<string, unknown>)) findStrictObjects(v, `${path}.${k}`, seen, out)
  }
  if (def.element) findStrictObjects(def.element, `${path}[]`, seen, out)
  if (Array.isArray(def.options)) def.options.forEach((o, i) => findStrictObjects(o, `${path}|[${i}]`, seen, out))
  if (def.innerType) findStrictObjects(def.innerType, path, seen, out)
  if (def.in) findStrictObjects(def.in, path, seen, out)
  if (def.valueType) findStrictObjects(def.valueType, `${path}{}`, seen, out)
  return out
}

/**
 * Grandfathered strict sub-objects in ANSWERS. This list may only shrink: when adding a new client response schema,
 * strip unknown keys (`z.object(...)`) rather than rejecting them (`z.strictObject(...)` / `.strict()`).
 */
const ALLOWED_STRICT_ANSWERS: Readonly<Record<string, readonly string[]>> = {
  me: ['me', 'me.can'],
  chatPage: [
    'chatPage.cards.actions[].batch.firstDetails[]',
    'chatPage.cards.actions[].batch.firstDetails[].rows[]',
    'chatPage.cards.actions[].levelTool',
    'chatPage.cards.actions[].plain',
    'chatPage.cards.actions[].spend',
    'chatPage.cards.actions[].spend.price',
    'chatPage.cards.settledQuestions[].steps[]',
    'chatPage.cards.settledQuestions[].connect|[0]',
    'chatPage.cards.settledQuestions[].connect|[1]',
    'chatPage.cards.settledQuestions[].libraryDelete',
    'chatPage.cards.settledQuestions[].libraryDelete.files[]',
  ],
  trace: ['trace.steps[].io'],
  routineRunChat: [
    'routineRunChat.approvals[].batch.firstDetails[]',
    'routineRunChat.approvals[].batch.firstDetails[].rows[]',
    'routineRunChat.approvals[].levelTool',
    'routineRunChat.approvals[].plain',
    'routineRunChat.approvals[].spend',
    'routineRunChat.approvals[].spend.price',
  ],
  today: [
    'today.items[].reorder',
    'today.items[].reorder.lines[]',
    'today.items[].reorder.lines[].overdue',
  ],
  skills: ['skills[].references[]'],
  skillPage: ['skillPage', 'skillPage.references[]'],
  skill: ['skill.references[]'],
  dataExportCheck: ['dataExportCheck'],
  actions: [
    'actions.items[].batch.firstDetails[]',
    'actions.items[].batch.firstDetails[].rows[]',
    'actions.items[].levelTool',
    'actions.items[].plain',
    'actions.items[].spend',
    'actions.items[].spend.price',
  ],
  actionCard: [
    'actionCard.batch.firstDetails[]',
    'actionCard.batch.firstDetails[].rows[]',
    'actionCard.levelTool',
    'actionCard.plain',
    'actionCard.spend',
    'actionCard.spend.price',
  ],
  questions: [
    'questions.items[].steps[]',
    'questions.items[].connect|[0]',
    'questions.items[].connect|[1]',
    'questions.items[].libraryDelete',
    'questions.items[].libraryDelete.files[]',
  ],
  question: [
    'question.steps[]',
    'question.connect|[0]',
    'question.connect|[1]',
    'question.libraryDelete',
    'question.libraryDelete.files[]',
  ],
  actionItems: ['actionItems.items[].detail', 'actionItems.items[].detail.rows[]'],
  ceiling: ['ceiling.items[]'],
  ceilingRow: ['ceilingRow'],
  toolList: ['toolList.writes[]'],
  connectionDetect: ['connectionDetect.destinations'],
  connection: ['connection.destinations'],
}

describe('client response forward-compatibility guardrail', () => {
  it('detects strict objects inside nested schemas (probe)', () => {
    const strictSchema = z.object({ ok: z.boolean(), nested: z.strictObject({ id: z.string() }) })
    expect(findStrictObjects(strictSchema, 'sample')).toEqual(['sample.nested'])

    const lenientSchema = z.object({ ok: z.boolean(), nested: z.object({ id: z.string() }) })
    expect(findStrictObjects(lenientSchema, 'sample')).toEqual([])
  })

  it('no new client ANSWERS schema introduces a strict object that breaks open tabs during rolling deploys', () => {
    const actual: Record<string, string[]> = {}
    for (const [key, schema] of Object.entries(ANSWERS)) {
      const found = findStrictObjects(schema, key)
      if (found.length) actual[key] = found
    }
    expect(actual).toEqual(ALLOWED_STRICT_ANSWERS)
  })

  it('degrades unknown future message parts and ignores additive fields on socket events and stored chat pages', () => {
    const instant = { iso: '2026-12-01T00:00:00.000Z', ms: 1796083200000 }
    const liveEvent = {
      type: 'part',
      turnId: 't_AAAAAAAAAAAAAAAAAAAAAA',
      messageId: 't_AAAAAAAAAAAAAAAAAAAAAA.1',
      model: 'balanced',
      at: instant,
      part: { type: '__future_card_type__', payload: { any: 1 } },
      __futureEnvelopeField: true,
    }
    const parsedLive = SOCKET.event.safeParse(liveEvent)
    expect(parsedLive.success).toBe(true)
    if (parsedLive.success && parsedLive.data.type === 'part') {
      expect(parsedLive.data.part).toEqual({ type: 'unknown' })
    }

    const page = {
      chat: {
        id: 'c_AAAAAAAAAAAAAAAAAAAAAA',
        title: 'Test',
        customTitle: null,
        pinned: false,
        deleted: false,
        at: instant,
        rev: 1,
        running: false,
        openedAt: null,
        __futureChatField: 'ignored',
      },
      messages: [
        {
          id: 't_AAAAAAAAAAAAAAAAAAAAAA.1',
          role: 'agent',
          turnId: 't_AAAAAAAAAAAAAAAAAAAAAA',
          runId: 'r_AAAAAAAAAAAAAAAAAAAAAA',
          pos: 0,
          at: instant,
          model: 'balanced',
          trace: 'tr_1',
          part: { type: '__future_card_type__', data: 123 },
        },
      ],
      files: [],
      nextCursor: null,
      runs: [],
      __futurePageField: 42,
    }
    const parsedPage = ANSWERS.chatPage.safeParse(page)
    expect(parsedPage.success).toBe(true)
    if (parsedPage.success) {
      const msg = parsedPage.data.messages[0]
      expect(msg?.role === 'agent' ? msg.part : null).toEqual({ type: 'unknown' })
    }
  })
})
