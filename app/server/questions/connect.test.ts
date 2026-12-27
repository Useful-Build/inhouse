// Connect from chat (`connect_propose`), on the real turn engine and D1. Ways it could fail, written first:
//  1. an address that hides another host (a user part, a port, an encoding, a backslash), a non-https or non-ASCII one,
//     a local name or an address literal is proposed, or a host is shown decoded instead of as written;
//  2. a catalog key that isn't the catalog's makes a card, or a catalog endpoint given as an address isn't that entry;
//  3. a card shows in a Member's chat, a routine's, a long job's, or a second time for the same message of the person;
//  4. proposing fetches anything (detect runs only after an Admin's click, in the browser);
//  5. the card's row doesn't say what it proposes, or a plain question's row says it does.
import { env } from 'cloudflare:workers'
import fc from 'fast-check'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RunEventBody } from '../../shared/protocol/index.ts'
import type { SendTurnResult } from '../../shared/contract/runs.ts'
import { runs } from '../../shared/testing/prop-runs.ts'
import { SEC, d1Chat, ev, inAgent, settle } from '../testing/brand-agent/core-harness.ts'
import type { Harness } from '../testing/brand-agent/core-harness.ts'
import type { Refusal } from '../do/brand-agent/ports.ts'
import { waitingQuestionOf } from './agent.ts'
import { questionOnDeferred } from './ask.ts'
import { CATALOG, catalogEntry, listedCatalog } from '../../shared/catalog.ts'
import type { CatalogEntry } from '../../shared/catalog.ts'
import { CONNECT_OPTIONS, CONNECT_TOOL, ConnectProposeInputSchema, PROPOSAL_REFUSAL_TEXT, appliedModes, catalogKeyWords, connectedText, proposalOf, proposedAddress } from './connect.ts'
import { z } from 'zod'
import { ChatIdSchema } from '../../shared/contract/chat-ids.ts'
import { MemberIdSchema } from '../../shared/contract/members.ts'
import { questionStore } from './store.ts'
import { toQuestion } from './types.ts'

const db = env.DB
const store = questionStore({ db })
const ok = (r: SendTurnResult | Refusal): SendTurnResult => {
  if ('refused' in r) throw new Error(`refused ${JSON.stringify(r.refused)}`)
  return r
}
const qid = (turnId: string) => `q_${turnId.slice(2)}`
const resumes = (h: Harness, id: string) => h.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM turns WHERE client_key = ?', `resume_${id}`).one().n

afterEach(() => vi.restoreAllMocks())

describe('the address, by its text alone (failure 1)', () => {
  it('takes a plain https address of a public name, its host as written (an xn-- label as it is)', () => {
    expect(proposedAddress('https://mcp.kestreldesk.com/mcp')).toEqual({ ok: { address: 'https://mcp.kestreldesk.com/mcp', host: 'mcp.kestreldesk.com', href: 'https://mcp.kestreldesk.com/mcp' } })
    expect(proposedAddress(' HTTPS://MCP.Kestreldesk.com/ ')).toEqual({ ok: { address: 'https://mcp.kestreldesk.com', host: 'mcp.kestreldesk.com', href: 'https://mcp.kestreldesk.com/' } })
    expect(proposedAddress('https://xn--bcher-kva.example/mcp')).toMatchObject({ ok: { host: 'xn--bcher-kva.example' } })
  })
  it.each([
    ['https://user:pw@mcp.example.com/mcp', 'userinfo'], ['https://user@mcp.example.com/', 'userinfo'], ['https://mcp.example.com@evil.example/', 'userinfo'],
    ['https://mcp.example.com:8443/mcp', 'port'], ['https://mcp.example.com:443/mcp', 'port'], ['https://mcp.example.com:/mcp', 'port'],
    ['http://mcp.example.com/mcp', 'not_https'], ['ftp://mcp.example.com/', 'not_https'], ['mcp.example.com/mcp', 'not_https'], ['https:mcp.example.com', 'not_https'],
    ['https://bücher.example/mcp', 'not_ascii'], ['https://mcp.example.com/ü', 'not_ascii'], ['https://mcp.exam ple.com/', 'not_ascii'], ['https://mcp.example.com/\u0000', 'not_ascii'],
    ['https://mcp.example.com/mcp?x=1', 'query'], ['https://mcp.example.com/#a', 'query'],
    ['https://127.0.0.1/mcp', 'not_public'], ['https://10.0.0.8/mcp', 'not_public'], ['https://8.8.8.8/mcp', 'not_public'], ['https://[::1]/mcp', 'not_public'],
    ['https://localhost/mcp', 'not_public'], ['https://intranet/mcp', 'not_public'], ['https://a.localhost/', 'not_public'],
    ['https://-bad.example.com/', 'not_public'], ['https://mcp.example.com./', 'not_public'], ['https://mcp.example.123/', 'not_address'],
    ['https://mcp.ex%61mple.com/', 'not_address'], ['https://mcp.example.com\\@evil.example/', 'not_address'], ['https:///mcp', 'not_address'],
  ])('refuses %s (%s)', (raw, why) => {
    expect(proposedAddress(raw)).toEqual({ refused: why })
  })
  it('property: an accepted address names exactly its host, with no user part, port, query or fragment, in plain ASCII', () => {
    const label = fc.stringMatching(/^[a-z0-9](?:[a-z0-9-]{0,10}[a-z0-9])?$/)
    fc.assert(fc.property(fc.array(label, { minLength: 1, maxLength: 3 }), fc.constantFrom('com', 'io', 'app'), fc.stringMatching(/^(?:\/[a-z0-9._-]{0,8}){0,3}$/), (labels, tld, path) => {
      const host = [...labels, tld].join('.')
      const r = proposedAddress(`https://${host}${path}`)
      if (!('ok' in r)) return
      const u = new URL(r.ok.address)
      expect([u.hostname, u.username, u.password, u.port, u.search, u.hash]).toEqual([host, '', '', '', '', ''])
      expect(r.ok.host).toBe(host)
      expect(r.ok.address).toMatch(/^[\x21-\x7e]+$/)
    }), { numRuns: runs('default') })
  })
  it('property: any text with a character outside printable ASCII is refused', () => {
    fc.assert(fc.property(fc.string(), fc.constantFrom('é', 'ı', '​', ' ', '\t', 'а'), fc.string(), (a, odd, b) => {
      expect(proposedAddress(`https://mcp.example.com/${a}${odd}x${b}`)).toEqual({ refused: 'not_ascii' })
    }), { numRuns: runs('default') })
  })
})

describe('the proposal (failure 2)', () => {
  const parse = (v: unknown) => ConnectProposeInputSchema.parse(v)
  it('a catalog key is the catalog entry; any other key is refused', () => {
    expect(proposalOf(parse({ catalogKey: 'klaviyo' }), LISTED)).toEqual({ ok: { proposal: { kind: 'catalog', catalogKey: 'klaviyo' }, name: 'Klaviyo', question: 'Connect Klaviyo?' } })
    for (const k of ['shopify', 'slack', 'Klaviyo', 'klaviyo ', '__proto__', 'constructor', '', 'notion']) expect(proposalOf(parse({ catalogKey: k }), LISTED), k).toEqual({ refused: 'unknown_tool' })
  })
  it("a catalog entry's exact endpoint given as an address is that entry; another path on its host is a tool Inhouse doesn't know", () => {
    expect(proposalOf(parse({ address: 'https://mcp.klaviyo.com/mcp', reason: 'Their docs name it.' }), LISTED)).toMatchObject({ ok: { proposal: { kind: 'catalog', catalogKey: 'klaviyo' } } })
    expect(proposalOf(parse({ address: 'https://mcp.stripe.com', reason: 'Stripe.' }), LISTED)).toMatchObject({ ok: { proposal: { kind: 'catalog', catalogKey: 'stripe' } } })
    expect(proposalOf(parse({ address: 'https://mcp.klaviyo.com/other', reason: 'A guess.' }), LISTED)).toEqual({
      ok: { proposal: { kind: 'address', address: 'https://mcp.klaviyo.com/other', host: 'mcp.klaviyo.com' }, name: 'the tool at mcp.klaviyo.com', question: 'A guess.' },
    })
  })
  it('an open entry is listed and makes a catalog card by its key or exact endpoint; a closed entry stays unlisted: its key is refused, and its endpoint is an address card like any other', () => {
    const listed = listedCatalog()
    expect(listed.map(e => e.key)).toEqual(['klaviyo', 'notion', 'linear', 'airtable', 'mailchimp', 'gorgias', 'stripe', 'paypal', 'customerio', 'shipbob', 'loopreturns', 'triplewhale', 'higgsfield'])
    for (const e of CATALOG) {
      if (e.closed === undefined) {
        const card = { ok: { proposal: { kind: 'catalog', catalogKey: e.key }, name: e.name, question: `Connect ${e.name}?` } }
        expect(proposalOf(parse({ catalogKey: e.key })), e.key).toEqual(card)
        expect(proposalOf(parse({ address: e.endpoint, reason: 'Its docs name it.' })), e.key).toEqual(card)
      } else {
        expect(proposalOf(parse({ catalogKey: e.key })), e.key).toEqual({ refused: 'unknown_tool' })
        const host = new URL(e.endpoint).host
        expect(proposalOf(parse({ address: e.endpoint, reason: 'Its docs name it.' })), e.key).toMatchObject({ ok: { proposal: { kind: 'address', host }, name: `the tool at ${host}` } })
      }
    }
    // With a test's own slice listed, only that slice makes catalog cards: another open entry stays an address.
    expect(proposalOf(parse({ address: 'https://mcp.notion.com/mcp', reason: 'Notion.' }), LISTED)).toMatchObject({ ok: { proposal: { kind: 'address' } } })
    expect(proposalOf(parse({ catalogKey: 'notion' }), LISTED)).toEqual({ refused: 'unknown_tool' })
    expect(PROPOSAL_REFUSAL_TEXT.unknown_tool).toBe("No card was shown: that isn't a tool Inhouse lists. The keys are klaviyo, notion, linear, airtable, mailchimp, gorgias, stripe, paypal, customerio, shipbob, loopreturns, triplewhale, higgsfield. For any other tool, propose its own address with a reason.")
  })
  it('the key is described by the listed tools: every open entry, never a closed one', () => {
    expect(ConnectProposeInputSchema.shape.catalogKey.description).toBe(catalogKeyWords(listedCatalog()))
    const words = catalogKeyWords(LISTED)
    expect(words).toContain('`klaviyo` (Klaviyo)')
    expect(words).toContain('`stripe` (Stripe)')
    expect(words).not.toContain('notion')
    const all = catalogKeyWords(listedCatalog())
    for (const e of CATALOG) {
      if (e.closed === undefined) expect(all, e.key).toContain(`\`${e.key}\` (${e.name})`)
      else expect(all, e.key).not.toContain(`\`${e.key}\``)
    }
  })
  it("what the agent reads once connected is what the hub applied: reads on only when some are, tools that ask still usable, all off said plainly", () => {
    expect(connectedText('Klaviyo', { read: 8, write: 0, ask: 0, off: 4 })).toBe('Connected Klaviyo (8 read tools on, 4 off). Find its tools with tool search and carry on with what they asked.')
    expect(connectedText('Klaviyo', { read: 1, write: 0, ask: 2, off: 0 })).toBe('Connected Klaviyo (1 read tool on, 2 that ask each time). Find its tools with tool search and carry on with what they asked.')
    const none = connectedText('Klaviyo', { read: 0, write: 0, ask: 0, off: 12 })
    expect(none).toContain('none of its 12 tools that read are on')
    // No tool marked read-only, each one asking first: connected and usable, never "off until an Admin turns them on".
    expect(connectedText('Mailchimp', { read: 0, write: 0, ask: 4, off: 0 })).toBe('Connected Mailchimp (4 that ask each time). Find its tools with tool search and carry on with what they asked.')
    expect(none).toContain('off until an Admin turns them on')
    expect(connectedText('the tool at mcp.example.com', null)).toContain('If none show, its tools are off until an Admin turns them on')
    // Neither unknown nor all-off ever says reads are on.
    for (const t of [none, connectedText('x', null)]) expect(t).not.toMatch(/^Connected|reads on|read tools? on/)
  })
  it('a proposal for the Admin alone says so beside the card on every kind, never in it; the whole team, asked for or left out, says nothing', () => {
    for (const input of [{ catalogKey: 'klaviyo' }, { address: 'https://mcp.klaviyo.com/mcp', reason: 'Their docs name it.' }, ADDR]) {
      const plain = proposalOf(parse(input), LISTED)
      const mine = proposalOf(parse({ ...input, whoUses: 'me' }), LISTED)
      if (!('ok' in plain) || !('ok' in mine)) throw new Error(`refused ${JSON.stringify(input)}`)
      expect(mine.ok).toEqual({ ...plain.ok, connectWho: 'me' })
      for (const who of [{}, { whoUses: 'everyone' }]) {
        const p = proposalOf(parse({ ...input, ...who }), LISTED)
        expect('ok' in p && 'connectWho' in p.ok, JSON.stringify({ ...input, ...who })).toBe(false)
      }
    }
    for (const bad of ['just me', 'team', '', true, null]) expect(ConnectProposeInputSchema.safeParse({ catalogKey: 'klaviyo', whoUses: bad }).success, String(bad)).toBe(false)
  })
  it("a card for the Admin alone never reads the team connection's tools as its own", async () => {
    const db = { prepare: () => { throw new Error('read the team connection') } } as unknown as D1Database
    expect(await appliedModes(db, { kind: 'catalog', catalogKey: 'klaviyo' }, 'me')).toBeNull()
  })
  it('the input is a key alone, or an address with a reason', () => {
    for (const bad of [{}, { catalogKey: 'klaviyo', address: 'https://a.example/' }, { catalogKey: 'klaviyo', reason: 'x' }, { address: 'https://a.example/' }, { address: 'https://a.example/', reason: ' ' }]) {
      expect(ConnectProposeInputSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    }
  })
})

/** Two listed entries (a test's own slice, never the shipped catalog): only these make catalog cards. */
const LISTED: CatalogEntry[] = ['klaviyo', 'stripe'].map(k => catalogEntry(k)!)
const ADDR = { address: 'https://mcp.billing.example/mcp', reason: 'Our billing tool.' }
const ADDR2 = { address: 'https://mcp.notes.example/mcp', reason: 'Our notes tool.' }

let n = 0
/** A person's message in `chatId` whose run defers `connect_propose` with `input`; the hook runs. Returns the turn. */
async function propose(h: Harness, chatId: string, owner: string, input: unknown, o: { toolUseId?: string; turn?: SendTurnResult } = {}) {
  const a = o.turn ?? ok(await h.submit(chatId, `key-c-${String(++n).padStart(6, '0')}`, { member: owner }))
  await settle()
  const deferred: RunEventBody = { type: 'deferred', toolUseId: o.toolUseId ?? 'tu_connect', toolName: CONNECT_TOOL, input }
  h.push(a.turnId, ev.started(), deferred, ev.checkpoint(2, 'u2', 1), ev.success(), ev.released({ mainEntries: 2, lastUuid: 'u2', lastUuidIndex: 1 }))
  await h.tick(SEC)
  return a
}
async function adminChat(chatId: string, memberId: string) {
  await d1Chat(chatId, memberId)
  await db.prepare("UPDATE members SET role = 'admin' WHERE id = ?").bind(memberId).run()
}
/** The resume the deferral took for a card it didn't show, played to its end. */
async function finishResume(h: Harness, id: string) {
  const r = h.turns().find(t => t.client_key === `resume_${id}`)!
  h.push(r.turn_id, ev.started(), ev.text('no card'), ev.checkpoint(3, 'u3', 2), ev.success(), ev.released({ mainEntries: 3, lastUuid: 'u3', lastUuidIndex: 2 }))
  await settle()
}

describe("who is shown a card (failures 3 to 5)", () => {
  it("an Admin's chat: one card that says what it proposes, Connect and Not now, and nothing fetched", () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    const fetched = vi.spyOn(globalThis, 'fetch')
    await adminChat('c-conn-admin', 'm_cadmin')
    const a = await propose(h, 'c-conn-admin', 'm_cadmin', { address: 'https://mcp.billing.example/mcp', reason: 'Our billing tool.' })
    const row = (await store.get(qid(a.turnId)))!
    expect(row).toMatchObject({ asked_of: 'm_cadmin', question: 'Our billing tool.', options_json: JSON.stringify(CONNECT_OPTIONS), connect_json: '{"kind":"address","address":"https://mcp.billing.example/mcp","host":"mcp.billing.example"}', state: 'open' })
    expect(toQuestion(row)).toMatchObject({ options: ['Connect', 'Not now'], connect: { kind: 'address', host: 'mcp.billing.example' } })
    expect(waitingQuestionOf(h.sql, 'c-conn-admin')).toBe(row.id)
    expect(fetched).not.toHaveBeenCalled()
  }))

  it('an address card keeps its host as written and the reason as its words', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await adminChat('c-conn-addr', 'm_cadmin2')
    const a = await propose(h, 'c-conn-addr', 'm_cadmin2', { address: 'https://MCP.Kestreldesk.com/mcp', reason: 'Kestreldesk names this as its MCP server.' })
    expect(toQuestion((await store.get(qid(a.turnId)))!)).toMatchObject({
      question: 'Kestreldesk names this as its MCP server.', connect: { kind: 'address', address: 'https://mcp.kestreldesk.com/mcp', host: 'mcp.kestreldesk.com' },
    })
  }))

  it("a Member's chat, a refused address or an unknown key: no card, and the call runs again at once to say why", () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await d1Chat('c-conn-member', 'm_cmember')
    await adminChat('c-conn-bad', 'm_cadmin3')
    for (const [chat, owner, input] of [
      ['c-conn-member', 'm_cmember', { catalogKey: 'klaviyo' }],
      ['c-conn-bad', 'm_cadmin3', { address: 'https://user:pw@mcp.example.com/mcp', reason: 'x' }],
      ['c-conn-bad', 'm_cadmin3', { catalogKey: 'zendesk' }],
      ['c-conn-bad', 'm_cadmin3', { catalogKey: 'klaviyo', address: 'https://mcp.example.com/' }],
    ] as const) {
      const a = await propose(h, chat, owner, input)
      expect(await store.get(qid(a.turnId)), JSON.stringify(input)).toBeNull()
      expect(resumes(h, qid(a.turnId))).toBe(1)
      expect(waitingQuestionOf(h.sql, chat)).toBeNull()
      await finishResume(h, qid(a.turnId))
    }
  }))

  it("a long job's turn and a routine's chat: no card", () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await adminChat('c-conn-job', 'm_cadmin4')
    const turn = ok(await h.submit('c-conn-job', 'key-c-job', { member: 'm_cadmin4' }))
    await settle()
    h.sql.exec("UPDATE turns SET job_id = 'j_1', job_n = 0 WHERE turn_id = ?", turn.turnId)
    const a = await propose(h, 'c-conn-job', 'm_cadmin4', ADDR, { turn })
    expect(await store.get(qid(a.turnId))).toBeNull()
    expect(resumes(h, qid(a.turnId))).toBe(1)
    // A routine's chat is owned by the system member, never an Admin: the same deferral, read directly.
    const resumed: string[] = []
    await questionOnDeferred({ questionId: 'q_RoutineRoutineRoutine1', chatId: 'c-conn-job', turnId: turn.turnId, runId: turn.runId, ownerId: 'm_system', toolUseId: 'tu_r', toolName: CONNECT_TOOL, input: ADDR },
      { env, nowMs: h.clock.now, sql: h.sql, scheduler: h.sched, agent: h.core, resumeDeferred: async (_c: string, d: string, q: string) => { resumed.push(`${d}:${q}`); return { refused: { code: 'not_found' } } } } as never)
    expect(resumed).toEqual(['deny:q_RoutineRoutineRoutine1'])
    expect(await store.get('q_RoutineRoutineRoutine1')).toBeNull()
  }))

  it('one card for each message the person sends: a second proposal after the first card is answered makes none until a new message', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await adminChat('c-conn-cap', 'm_cadmin5')
    const first = await propose(h, 'c-conn-cap', 'm_cadmin5', ADDR, { toolUseId: 'tu_c1' })
    const id = qid(first.turnId)
    expect(await store.get(id)).not.toBeNull()
    // Not now: the turn resumes, and the agent proposes again in the resumed turn.
    await store.answer(id, ['Not now'], { actorId: 'm_cadmin5', requestId: 'req-c1', nowMs: h.clock.now })
    ok(await h.core.resumeDeferred('c-conn-cap', 'allow', id))
    await settle()
    const resumed = h.turns().find(t => t.client_key === `resume_${id}`)!
    h.clock.now += SEC
    const again = await propose(h, 'c-conn-cap', 'm_cadmin5', ADDR2, { toolUseId: 'tu_c2', turn: { turnId: resumed.turn_id, runId: resumed.run_id } as SendTurnResult })
    expect(await store.get(qid(again.turnId))).toBeNull()
    expect(resumes(h, qid(again.turnId))).toBe(1)
    await finishResume(h, qid(again.turnId))
    // The person's next message may be shown one again.
    h.clock.now += SEC
    const next = await propose(h, 'c-conn-cap', 'm_cadmin5', ADDR2, { toolUseId: 'tu_c3' })
    expect(await store.get(qid(next.turnId))).toMatchObject({ connect_json: '{"kind":"address","address":"https://mcp.notes.example/mcp","host":"mcp.notes.example"}' })
  }))
})

/**
 * The question shapes as the release before `connectWho` read them, copied and frozen: a page left open across a release,
 * and a Worker after a rollback, still parse with these. The proposal's strictness is what matters, so it stays written
 * out here even as the contract moves on.
 */
const EarlierProposal = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('catalog'), catalogKey: z.string().regex(/^[a-z]{2,24}$/) }).strict(),
  z.object({ kind: z.literal('address'), address: z.string().max(2048), host: z.string().regex(/^[a-z0-9.-]{1,253}$/) }).strict(),
])
const EarlierInstant = z.object({ iso: z.string(), ms: z.number() })
const EarlierList = z.object({ items: z.array(z.object({
  id: z.string(), state: z.enum(['open', 'answered', 'expired', 'closed']), question: z.string().min(1), options: z.array(z.string()),
  chatId: ChatIdSchema.nullable(), askedAt: EarlierInstant, expiresAt: EarlierInstant,
  answer: z.string().nullable(), answeredBy: MemberIdSchema.nullable(), answeredAt: EarlierInstant.nullable(),
  connect: EarlierProposal.optional(),
})) })

describe('a "just me" card read by the release before it', () => {
  it('its list and its stored row read whole, without the choice; a row from before reads as the whole team', () => inAgent(async h => {
    h.core.setOnDeferred(questionOnDeferred)
    await adminChat('c-conn-old', 'm_cold')
    const a = await propose(h, 'c-conn-old', 'm_cold', { catalogKey: 'klaviyo', whoUses: 'me' })
    const row = (await store.get(qid(a.turnId)))!
    expect(row).toMatchObject({ connect_json: '{"kind":"catalog","catalogKey":"klaviyo"}', connect_who: 'me' })
    const sent = toQuestion(row)
    expect(sent).toMatchObject({ connectWho: 'me', connect: { kind: 'catalog', catalogKey: 'klaviyo' } })
    // The earlier page drops the field and keeps the whole list; the earlier Worker reads the stored proposal.
    const read = EarlierList.parse({ items: [sent] })
    expect(read.items[0]).not.toHaveProperty('connectWho')
    expect(EarlierProposal.parse(JSON.parse(row.connect_json!))).toEqual(sent.connect)
    // A row as the earlier Worker writes it, naming no such column.
    await db.prepare(`INSERT INTO questions (id, chat_id, turn_id, tool_use_id, asked_of, asked_as, question, options_json, state, created_at_ms, expires_at_ms, connect_json)
      SELECT 'q_EarlierEarlierEarlier1', chat_id, turn_id, 'tu_earlier', asked_of, asked_as, question, options_json, 'open', created_at_ms, expires_at_ms, connect_json FROM questions WHERE id = ?`).bind(row.id).run()
    const old = (await store.get('q_EarlierEarlierEarlier1'))!
    expect(old.connect_who).toBeNull()
    expect(toQuestion(old)).not.toHaveProperty('connectWho')
  }))
})
