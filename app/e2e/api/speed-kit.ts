// The speed bench's brand, shaped as house's (e2e/real/speed-bench.spec.ts, its `SEED` test): 14 connections, the brand's
// Slack among them and 13 live on the fixtures' open address with their tools confirmed, each one's sign-in object an
// ocean from the hub. On house the hub runs in Ashburn, beside the brand's objects, and the sign-in objects in Amsterdam
// and Frankfurt, so its account list asks each of the 14 one after another at about 97 ms an ask, its write tools ask
// them together, and so does its tool list. A sandbox's objects start near the test runner, in North America, so each
// connection's sign-in object is made in Western Europe (the test hook's `place`, a location hint) before anything else
// reaches it. Since house's objects move home on the hub's first reach (hub/signin/move.ts), so do these: the seed pays
// each move once, and the cases after it measure objects beside the hub, as house's are after that release. Every name
// here is invented; no vendor is signed in to (Slack is the fakes' own).
import { expect } from '@playwright/test'
import type { APIRequestContext } from '@playwright/test'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { CONNECTED_LOCATION, SLACK_ACCOUNT, connectSlack, hook, hubCall, readTools, slackShown } from './fakes-kit.ts'
import { actor, call } from './kit.ts'

/** House's count of connections, the brand's Slack among them. */
const CONNECTIONS = 14
/** The bench's own connections' account ids start so, then a run's tag and a number (a slug is at most 24 characters). */
const BENCH_PREFIX = 'mcp:sbench'
const OPEN_MCP = `https://${HOSTS.modern}/open/mcp`
const NO_ADDRESSES = { metadata: [], issuer: null, authorize: null, token: null, registration: null, revoke: null }
const admin = actor('admin')

/**
 * The brand's Slack connected and Shopify active, as e2e/ship/connectors.spec.ts makes them: `speed-tools` calls their
 * tools, and on a fresh deployment neither is connected (the call is refused and the scripted model's next turn misses).
 */
export async function connectorsReady(request: APIRequestContext): Promise<void> {
  if (!slackShown(await readTools(request))) expect((await connectSlack(request)).location, 'Slack connected for the bench').toBe(CONNECTED_LOCATION)
  const read = await hubCall(request, 'callTool', 'orders_search', { first: 1 })
  expect(read.ok, `the store answers a read: ${read.error?.code ?? 'no code'}`).toBe(true)
  expect((await readTools(request)).connected, 'Shopify shows as connected').toContain('shopify')
}

/** Makes the account's sign-in object in Western Europe under its old name (one made earlier stays where it is). */
async function placeFar(request: APIRequestContext, accountId: string): Promise<void> {
  const r = await hook(request, { op: 'place', accountId, region: 'weur' })
  expect(r.status, `placing ${accountId}'s sign-in object: ${r.text}`).toBe(200)
}

/** A live connection on the fixtures' open address (no sign-in), its tools at the hub's defaults (the connect dialog's Confirm). */
async function liveConnection(request: APIRequestContext, accountId: string): Promise<void> {
  const path = `/api/tools/connections/${encodeURIComponent(accountId)}`
  const made = await call(request, admin, 'POST', '/api/tools/connections', { json: {
    slug: accountId.slice('mcp:'.length), name: 'Bench desk', about: 'Invented notes for the speed bench',
    binding: { transport: 'https', path: 'none', destinations: { mcp: OPEN_MCP, ...NO_ADDRESSES }, settings: {} },
  } })
  expect(made.status, made.text).toBe(201)
  const listed = await call(request, admin, 'GET', `${path}/tools`)
  expect(listed.status, listed.text).toBe(200)
  const s = listed.json as { generation: number; rev: number; tools: { name: string; defHash: string; hidden: unknown }[] }
  const defaults = s.tools.filter(t => t.hidden === null).map(t => ({ name: t.name, defHash: t.defHash }))
  const applied = await call(request, admin, 'PUT', `${path}/tools`, { json: { generation: s.generation, ifRev: s.rev, defaults } })
  expect(applied.status, applied.text).toBe(200)
}

/** Removes every connection of the bench's own: this run's after S4, or what a run that stopped early left. */
export async function removeBenchConnections(request: APIRequestContext): Promise<void> {
  for (const id of Object.keys((await readTools(request)).details).filter(k => k.startsWith(BENCH_PREFIX))) {
    const r = await call(request, admin, 'DELETE', `/api/tools/connections/${encodeURIComponent(id)}`)
    expect(r.status, r.text).toBe(200)
  }
}

/**
 * The brand's connections made as house's, each sign-in object placed before anything reaches it: the brand's Slack
 * before its connect (`connectorsReady`; a Slack an earlier spec connected keeps its object where it is), then 13 of the
 * bench's own. Answers how many connections the brand then has, Slack included.
 */
export async function seedConnections(request: APIRequestContext): Promise<number> {
  await removeBenchConnections(request)
  await placeFar(request, SLACK_ACCOUNT)
  await connectorsReady(request)
  const tag = crypto.randomUUID().replaceAll('-', '').slice(0, 6)
  for (let i = 1; i < CONNECTIONS; i++) {
    const id = `${BENCH_PREFIX}${tag}${String(i).padStart(2, '0')}`
    await placeFar(request, id)
    await liveConnection(request, id)
  }
  const details = (await readTools(request)).details as Record<string, { connection?: { state?: string } }>
  const connections = Object.keys(details).filter(k => k.startsWith('mcp:'))
  for (const id of connections.filter(k => k.startsWith(BENCH_PREFIX))) expect(details[id]!.connection?.state, `${id} is live`).toBe('live')
  expect(connections.length, 'the brand has house\'s count of connections').toBeGreaterThanOrEqual(CONNECTIONS)
  return connections.length
}

/**
 * Stops every container, then polls until none is running. The control (route 67) destroys a running container and says
 * whether there was one, so a pass that finds none anywhere is the state read, not a wait.
 */
export async function stopRunners(request: APIRequestContext): Promise<void> {
  await expect.poll(async () => {
    let anyRunning = false
    for (let i = 0; i < 64; i++) {
      const r = await call(request, actor('release'), 'POST', '/api/ops/alarm', { json: { action: 'killRunner', runner: `runner-${i}` } })
      if (r.status === 404) return anyRunning
      expect(r.status, r.text).toBe(200)
      anyRunning ||= (r.json as { killed: boolean }).killed
    }
    throw new Error('route 67 never answered 404 for a runner up to runner-63')
  }, { timeout: 120_000, intervals: [2000], message: 'no container is running' }).toBe(false)
}

/**
 * Holds a run that was meant to start on a stopped container to that: the runner that took it was asleep or starting
 * when the pool asked it. A stopped kept-warm runner starts a container again by itself about 10 s later, so a send that
 * comes late could meet one already up and read as a fast cold start.
 */
export function expectColdStart(timing: { placements?: { tries: { answer: string; cold: boolean }[] }[] }): void {
  const took = (timing.placements ?? []).flatMap(p => p.tries).filter(t => t.answer === 'accepted')
  expect(took.map(t => t.cold), 'the runner that took the turn was not up when asked').toEqual([true])
}
