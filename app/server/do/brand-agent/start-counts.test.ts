// Count guard: the start of a warm follow-up turn (a chat's second message, its session resumable), run over the shipped
// reads (the model check, the prompt with a connection, the time line's facts, the brand's skills) on a D1 that counts.
// No clock: it pins how many D1 reads the start makes, how many of them wait on another, the calls to the pool and the
// ledger, and how many awaited steps run one after another. A later change that adds a read or a step before the
// model call fails here with the path named (docs/ci.md, "Count guards").
// Ways it can go wrong, written first:
//  - a read is added to the start (the prompt, the model check, the facts, the notes, the skills), or one is read twice;
//  - a read that ran beside the others now waits for another (the reads in a row grow);
//  - an awaited step is added between the claim and the placement, or two that ran together now run one after another;
//  - the start calls the pool or the ledger more than once each.
// The reads that are parallel by design are also pinned by start-parallel.property.test.ts (every read is asked before
// any answers); this file pins the totals. Behaviour of the start is pinned by the other start tests.
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { countGuard } from '../../../shared/testing/count-guard.ts'
import { skillFiles } from '../../brand-skills/store.ts'
import { openStores } from '../../db/stores.ts'
import { turnPromptDeps, turnSystemPrompt } from '../../prompt/connected.ts'
import { countingD1 } from '../../testing/counting-d1.ts'
import { d1Chat, fullAnswer, inAgent, MEMBER, settle } from '../../testing/brand-agent/core-harness.ts'
import { actionsOn } from './asks.ts'
import { modelUsable, brandWebSearch } from './model-check.ts'
import { turnFactsOf } from './turn-facts.ts'
import { savedNotesOf } from '../../mcp/tools/memory/notes.ts'

const FILE = 'server/do/brand-agent/start-counts.test.ts'
const PATH = 'on the start of a warm follow-up turn (before the model call)'
const A = MEMBER
const CHAT = 'c-warm-start'
const HASH = 'a'.repeat(64)

// The pinned numbers, found by running the shipped reads. Change them only with the reason in the PR.
/** D1 round trips of the start: the settings (models, web search), the prompt (operations, connections, acting member), the time line's facts, the saved notes (whether others read the chat, then the facts), the skills. */
const READS = 11
/** Of those, the ones that start while no other is in flight: the longest chain of reads that wait on each other. */
const IN_A_ROW = 2
/** Waves of awaited steps: the model check and the prompt together, then reserve, mint and place. */
const ROUNDS = 4

/** One team connection in the brand's copy, as a brand with a connected tool has: the prompt's connection reads then run. */
async function seedConnection(): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO tool_connections (account_id, slug, name, about, transport, path, connector, state, trusted, admin_may_sign_in, paused,
       generation, policy_rev, synced_at_ms, removed, removed_at_ms, req_id, owner, owner_known)
     VALUES ('mcp:team', 'team', 'team', '', 'https', 'none', NULL, 'live', 0, 0, 0, 1, 1, 1, NULL, NULL, 'req_test', NULL, 1)`,
  ).run()
  await env.DB.prepare(
    `INSERT INTO tool_connection_tools (account_id, name, hub_name, def_hash, mode, hidden, generation, synced_at_ms) VALUES ('mcp:team', 'search', 'team_search', ?, 'read', NULL, 1, 1)`,
  ).bind(HASH).run()
}

/** A hub that knows no accounts and lists no write tool: the connection reads run, the hub answers at once. */
const hub = {
  listAccounts: async () => ({ ok: true as const, value: [] }),
  listWriteTools: async () => ({ ok: true as const, value: [] }),
  listConnections: async () => ({ ok: true as const, value: [] }),
}

describe('the start of a warm follow-up turn', () => {
  it('reads D1 the pinned number of times, makes one call each to the pool and the ledger, and waits in 4 rounds', async () => {
    await d1Chat(CHAT, A)
    await seedConnection()
    const d1 = countingD1(env.DB)
    const asked: string[] = []
    const stores = openStores({ DB: d1.db, FILES: env.FILES, AUDIT_HASH_KEY: env.AUDIT_HASH_KEY })
    const checkModels = modelUsable(stores)
    const facts = turnFactsOf(d1.db)
    const notes = savedNotesOf(d1.db)
    const promptEnv = { DB: d1.db, HUB_CONNECT: hub }
    try {
      await inAgent(async h => {
        // The chat's first turn, answered and ended: the second is the warm follow-up.
        const first = await h.submit(CHAT, 'key-first')
        if (!('turnId' in first)) throw new Error(`not admitted: ${JSON.stringify(first)}`)
        await settle()
        h.push(first.turnId, ...fullAnswer('Hello.', 2))
        await settle()
        expect(h.turn(first.turnId).state).toBe('ended')

        // The second turn's start: every seam waits for the driver, which lets all that wait go at once and counts the round.
        const waiting: (() => void)[] = []
        h.core.beforeStep = () => new Promise<void>(go => waiting.push(go))
        const poolBefore = h.pool.calls.length
        const usageBefore = h.usage.calls.length
        const readsBefore = { ...d1.n }
        asked.length = 0
        const second = await h.submit(CHAT, 'key-second')
        if (!('turnId' in second)) throw new Error(`not admitted: ${JSON.stringify(second)}`)
        let rounds = 0
        for (let i = 0; h.turn(second.turnId).state !== 'live'; i++) {
          if (i > 40) throw new Error(`the start did not finish: ${JSON.stringify(h.turn(second.turnId))}`)
          await settle()
          if (waiting.length === 0) continue
          rounds++
          for (const go of waiting.splice(0)) go()
        }
        const reads = d1.n.reads - readsBefore.reads
        const inARow = d1.n.inARow - readsBefore.inARow
        // `drainState` is the object's own synchronous check; `place` is the one call out.
        const pool = h.pool.calls.slice(poolBefore).map(c => c.method).filter(m => m !== 'drainState')
        const ledger = h.usage.calls.slice(usageBefore).map(c => c.method)

        expect(reads, countGuard(PATH, 'D1 reads', FILE)).toBe(READS)
        expect(inARow, countGuard(PATH, 'D1 reads that wait on another', FILE)).toBe(IN_A_ROW)
        expect(pool, countGuard(PATH, 'calls to the runner pool', FILE)).toEqual(['place'])
        expect(ledger, countGuard(PATH, 'calls to the usage ledger', FILE)).toEqual(['reserve'])
        expect([...asked].sort(), countGuard(PATH, 'reads each of the model check, prompt, facts, notes and skills is asked', FILE)).toEqual(['facts', 'model', 'notes', 'prompt', 'skills'])
        expect(rounds, countGuard(PATH, 'awaited steps in a row (the model check and the prompt together, then reserve, mint, place)', FILE)).toBe(ROUNDS)
      }, {
        systemPrompt: (turnId, web, run) => { asked.push('prompt'); return turnSystemPrompt(turnPromptDeps(promptEnv, run ?? null), turnId, web) },
        modelUsable: ids => { asked.push('model'); return checkModels(ids) },
        webSearchOn: brandWebSearch(stores),
        brandSkills: ownerId => { asked.push('skills'); return skillFiles(d1.db, ownerId) },
        savedNotes: (...of) => { asked.push('notes'); return notes(...of) },
        turnFacts: (...of) => { asked.push('facts'); return facts(...of) },
        actionsOn: () => { asked.push('actions'); return actionsOn(d1.db) },
      })
    } finally {
      await env.DB.prepare('DELETE FROM tool_connection_tools').run()
      await env.DB.prepare('DELETE FROM tool_connections').run()
    }
  })
})
