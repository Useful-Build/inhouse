// The `watchlist` op (Stage 1 M5-W, N56): `watchlist_suggest` through the real `inhouse` MCP server on the test build, with
// the dry run scripted (the hub can't yet run a script unattended and name its tools: M5-P1b). Body
// `{ op: 'watchlist', action, as: { memberId, chatId? }, switch?, dryRun?, args? }`:
// - `suggest`: `tools/call` of `watchlist_suggest` with `args`, as the active person `as.memberId`, in their chat `as.chatId`
//   (made if it doesn't exist; an existing one must be theirs). The dry run answers what `dryRun` says (`ok` with a
//   `result` and the `tools` it called, or an `error` of `script_error`, `over_cap` or `unavailable`) and each request it
//   got is returned, so a spec can see the scope and the options it was made in. Answers `{ result, requests }`.
// - `list`: `tools/list`, answering the tool names, so a spec can see the tool absent or present.
// `switch` is the build's Proactive switch for the call (`on` by default): `off` is what a deployable build has.
// CLOSE TO AUTH, as the built-in `notify` op: it acts as a person with no sign-in. Test build only (./registry.ts).
import { z } from 'zod'
import { ensureChat } from '../../db/chats.ts'
import { handleMcp } from '../../mcp/server/index.ts'
import type { DryRunAnswer, DryRunRequest, WatchWiring } from '../../mcp/tools/watchlist/dry-run.ts'
import { defineFakesOp, ok, refuse } from './registry.ts'

const id = z.string().min(1).max(200)
const Schema = z.strictObject({
  op: z.literal('watchlist'),
  action: z.enum(['suggest', 'list']),
  as: z.strictObject({ memberId: id, chatId: id.optional() }),
  switch: z.enum(['on', 'off']).optional(),
  args: z.unknown().optional(),
  dryRun: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('ok'), result: z.unknown(), tools: z.array(z.string().max(200)).max(200) }),
    z.strictObject({ kind: z.literal('error'), why: z.enum(['script_error', 'over_cap', 'unavailable']), detail: z.string().max(600).optional() }),
  ]).optional(),
})

const tail = () => crypto.randomUUID().replaceAll('-', '').slice(0, 22)

export const watchlistOp = defineFakesOp({
  name: 'watchlist',
  schema: Schema,
  async run(op, env) {
    const member = await env.DB.prepare("SELECT id FROM members WHERE id = ? AND kind = 'person' AND status = 'active'").bind(op.as.memberId).first<{ id: string }>()
    if (!member) return refuse(400, 'unknown_member')
    const chatId = op.as.chatId ?? `c_fakes_${tail()}`
    if (op.as.chatId !== undefined) {
      const chat = await env.DB.prepare('SELECT owner_id FROM chats WHERE id = ?').bind(chatId).first<{ owner_id: string }>()
      if (chat && chat.owner_id !== member.id) return refuse(400, 'chat_not_members')
    }
    await ensureChat(env.DB, { id: chatId, ownerId: member.id, title: 'A watchlist test chat' })
    const requests: DryRunRequest[] = []
    const d = op.dryRun
    const answer: DryRunAnswer = d?.kind === 'ok'
      ? { ok: true, result: d.result, tools: d.tools }
      : d?.kind === 'error' && d.why === 'script_error' ? { ok: false, why: 'script_error', detail: d.detail ?? 'the script failed' }
        : { ok: false, why: d?.kind === 'error' && d.why === 'over_cap' ? 'over_cap' : 'unavailable' }
    const watch: WatchWiring = { on: () => op.switch !== 'off', dryRun: async r => { requests.push(r); return answer } }
    const message = op.action === 'list'
      ? { jsonrpc: '2.0', id: 1, method: 'tools/list' }
      : { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'watchlist_suggest', arguments: op.args ?? {} } }
    const res = await handleMcp(
      new Request('https://egress.invalid/mcp/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(message) }),
      { memberId: member.id, chatId, runId: `r_${tail()}`, turnId: `t_fakes_${tail()}` },
      { db: env.DB, questions: true, watch },
    )
    const answered = (await res.json()) as { result?: { tools?: { name: string }[]; isError?: boolean; structuredContent?: Record<string, unknown>; content?: { text?: string }[] } }
    if (op.action === 'list') return ok({ tools: answered.result?.tools?.map(t => t.name) ?? [] })
    return ok({ result: answered.result ?? null, chatId, requests })
  },
})
