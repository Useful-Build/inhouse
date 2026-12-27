// The fake OAuth MCP servers' tokens (Slack and notes), kept in the singleton `__test-fakes__` SignIn Durable Object's
// SQLite KV (M3 paid run 3, W15 and W29; the Slack twin of #619's ./write-store.ts).
//
// Every upstream request of the hub's test build is served in that one DO (signin.ts `upstreamFor`), but the fake lives
// in its isolate's module memory. On the eval deployment a Slack case connects Slack (the fake issues a token), then the
// harness seeds the workspace, lists the case's channels and reads both back (each step a wrangler D1 call), checks the
// case, starts the turn, and only then does the turn's Slack read reach the DO: a stretch in which nothing reaches it, so
// its isolate can go (#619 saw such restarts drop the Shopify write fake's tokens). A fresh fake has issued no token, so
// the read's token gets a 401, the hub's re-send gets another, the account ends `credentials_rejected`, and the planted
// message never reaches the model ("not exercised"). Bound here, the fake reads its tokens back from the DO's storage on
// its first use in an isolate and writes them there after every change (a token issued, refreshed or revoked).
//
// One key per profile holds the whole `FakeMcpCore` (the live tokens only: a few entries). The write is the sync KV's
// `put`, so the DO holds the token endpoint's answer until the token is durable (a token answered and then lost is the
// failure this file exists for); token changes are rare (a connect, a disconnect, a refresh), so the wait costs nothing
// a spec feels. A kept copy that isn't a whole `FakeMcpCore` of this code's version is written over.
//
// Rules: as ./index.ts. Reached only from ./index.ts, so the deployable bundle drops it.
import type { FakeMcpServer } from '../../test/upstreams/mcp/server'

export const mcpStoreKey = (profile: FakeMcpServer['profile']): string => `test-fakes:mcp:${profile}:core`

/** Binds `fake` to `kv`: puts back the tokens kept there, then keeps every later change. Answers whether any were put back. */
export function bindMcpStore(fake: FakeMcpServer, kv: Pick<SyncKvStorage, 'get' | 'put'>): boolean {
  const key = mcpStoreKey(fake.profile)
  const restored = fake.restore(kv.get<unknown>(key))
  fake.onChange = () => kv.put(key, fake.snapshot())
  fake.onChange()
  return restored
}
