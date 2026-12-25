// What the Library tools' test files share: the brand's members, a chat, files in each state the Library page knows
// (a team upload, a chat attachment; a chat output is each file's own, since only named callers may build a files key), a call through the composed handler map, and a bucket held at a gate.
import { env } from 'cloudflare:workers'
import { expect } from 'vitest'
import { openStores } from '../../../../db/stores.ts'
import { fileStore } from '../../../../files-io/store.ts'
import type { ToolDeps, ToolResult, ToolScope } from '../../../server/tool.ts'
import { TOOL_HANDLERS } from '../../index.ts'

export const db = env.DB
export const bucket = env.FILES
export const stores = openStores(env)
export const files = fileStore({ db, bucket })
export const enc = new TextEncoder()
export const MEMBER = 'm_libt_member'
export const ADMIN = 'm_libt_admin'
export const OTHER = 'm_libt_other'
export const SYSTEM = 'm_system'
let n = 0
export const uniq = () => `${++n}${Math.random().toString(36).slice(2, 8)}`
export const deps: ToolDeps = { db, bucket, answerStands: async () => true }

/** The three people every test file here acts as; a file calls it in its `beforeAll`. */
export async function seedMembers() {
  for (const [id, role, name] of [[MEMBER, 'member', 'Mia Lund'], [ADMIN, 'admin', 'Ari Holt'], [OTHER, 'member', 'Oli Berg']]) {
    await db.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES (?, 'person', ?, 'active', ?, ?, 1)").bind(id, role, name, `${id}@example.com`).run()
  }
}

export const newChat = async (owner: string, title = 'Private title of a chat') => {
  const id = `chat-${uniq()}`
  await db.prepare('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, ?, 1, 1)').bind(id, owner, title).run()
  return id
}
/** A chat attachment (an input), the chat owner's own. */
export async function input(chatId: string, owner: string, name: string, body: string): Promise<string> {
  const bytes = enc.encode(body)
  const request = new Request('https://brand.example.test/x', { method: 'POST', headers: { 'Content-Length': String(bytes.length) }, body: bytes })
  const saved = await files.saveInput({ chatId, name, request, createdBy: owner, nowMs: 7 })
  if ('refused' in saved) throw new Error(saved.refused)
  return saved.id
}
/** A team upload through the Library's own store (route 63's). */
export async function upload(by: string, name: string, body: string, atMs = 10): Promise<string> {
  const bytes = enc.encode(body)
  const request = new Request('https://brand.example.test/u', { method: 'POST', headers: { 'Content-Length': String(bytes.length) }, body: bytes })
  const saved = await stores.library.upload({ name, request, sha256: undefined, at: { actorId: by, requestId: `req-${uniq()}`, nowMs: atMs } })
  if (!('ok' in saved)) throw new Error(saved.refused)
  return saved.ok.id
}
export const remove = async (id: string, by: string) => {
  const row = (await stores.library.byId(id))!
  const out = await stores.library.delete([{ id, ifRev: row.rev }], { actorId: by, requestId: `req-${uniq()}`, nowMs: 20 })
  expect(out).toHaveProperty('ok')
}

export const scope = (memberId: string, chatId: string): ToolScope => ({
  memberId, chatId, runId: 'r_AAAAAAAAAAAAAAAAAAAAAA', turnId: 't_AAAAAAAAAAAAAAAAAAAAAA', nowMs: 1_800_000_000_000, requestId: `req-${uniq()}`,
})
export async function call(name: 'library_search' | 'library_get' | 'library_delete', args: Record<string, unknown>, s: ToolScope, d: ToolDeps = deps): Promise<ToolResult> {
  const h = TOOL_HANDLERS.get(name)!
  const parsed = h.input.safeParse(args)
  if (!parsed.success) throw new Error(`${name}: ${parsed.error.message}`)
  return h.call(parsed.data, s, d)
}

/**
 * The files bucket with its `put` held at a gate: `entered` resolves once a copy's bytes start (its row is reserved by
 * then), and nothing reaches R2 until `release()`. Every key put is kept, to check a losing copy left no object.
 */
export function gatedBucket(o: { deleteThrows?: boolean } = {}) {
  let enter!: () => void
  let release!: () => void
  const entered = new Promise<void>(r => (enter = r))
  const go = new Promise<void>(r => (release = r))
  const keys: string[] = []
  const put = async (key: string, ...rest: unknown[]) => {
    keys.push(key)
    enter()
    await go
    return (bucket.put as (...a: unknown[]) => Promise<unknown>)(key, ...rest)
  }
  const del = async () => {
    throw new Error('R2 delete failed')
  }
  const b = new Proxy(bucket, {
    get: (t, p) => (p === 'put' ? put : p === 'delete' && o.deleteThrows ? del : typeof Reflect.get(t, p) === 'function' ? (Reflect.get(t, p) as (...a: unknown[]) => unknown).bind(t) : Reflect.get(t, p)),
  })
  return { deps: { ...deps, bucket: b } as ToolDeps, entered, release, keys }
}
export const errorOf = (r: ToolResult) => r.structuredContent?.error
