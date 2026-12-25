// What drawing the Library's pictures costs, through the real API (sign-in stubbed; Origin, access, D1 and R2 real). From app/:
//   node evals/results/2026-12-25-10wh-small-pictures/make-pictures.mjs <folder>
//   PICS_DIR=<folder> npx vitest run --config evals/results/2026-12-25-10wh-small-pictures/vitest.config.mjs --silent=false
// Before draws each file's `src`, which is what main draws; after draws `small ?? src`. Each prints one `ROW {json}` line.
// Every picture is its own file and R2 key; the originals' bytes come from eight stored objects, so the disk stays small.
import { env } from 'cloudflare:workers'
import { beforeAll, it, vi } from 'vitest'
import { accessMatrix } from '../../../server/access-matrix.ts'
import { api } from '../../../server/api.ts'
import { checkAccess, checkOrigin } from '../../../server/auth/index.ts'
import { openStores } from '../../../server/db/stores.ts'
import { personPrincipal } from '../../../server/db/test-support.ts'
import { newFileId } from '../../../server/files-io/bytes.ts'
import { routes } from '../../../server/routes.ts'

const ME = 'm_bench'
const n = { d1: 0, get: 0, put: 0, del: 0, transforms: 0 }
let slowest = 0
const stored = new Map() // a file's key -> the shared object with its bytes
const bound = (t, k) => { const v = Reflect.get(t, k); return typeof v === 'function' ? v.bind(t) : v }
const FILES = new Proxy(env.FILES, { get: (t, k) => {
  if (k === 'get') return (key, o) => { n.get++; return t.get(stored.get(key) ?? key, o) }
  if (k === 'put') return (...a) => { n.put++; return t.put(...a) }
  if (k === 'delete') return (...a) => { n.del++; return t.delete(...a) }
  return bound(t, k)
} })
const DB = new Proxy(env.DB, { get: (t, k) => k === 'prepare' ? q => { n.d1++; return t.prepare(q) } : bound(t, k) })
let breakIt = false
const IMAGES = { input: s => { n.transforms++; return env.IMAGES.input(breakIt ? new Response('not a picture').body : s) } }
const parts = {
  authenticate: async () => ({ principal: personPrincipal(ME, 'admin') }), checkOrigin, checkAccess, stores: e => openStores(e), routes, accessMatrix, changed: async () => undefined,
}
const send = (E, path) => api(parts, new Request(`https://bench.example.test${path}`), E, { waitUntil() {}, passThroughOnException() {} }, crypto.randomUUID())
const ON = { ...env, DB, FILES, IMAGES }
const OFF = { ...env, DB, FILES, IMAGES: undefined }

async function visit(E, paths) {
  for (const k of Object.keys(n)) n[k] = 0
  slowest = 0
  let bytes = 0
  const answers = {}
  const queue = [...paths]
  // Six at a time, about what a browser keeps going for one page over HTTP/1; the order doesn't change a count.
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let p = queue.shift(); p !== undefined; p = queue.shift()) {
      const t = performance.now()
      const res = await send(E, p)
      for await (const b of res.body) bytes += b.byteLength
      const kind = `${res.status} ${res.headers.get('content-type')}`
      answers[kind] = (answers[kind] ?? 0) + 1
      slowest = Math.max(slowest, performance.now() - t)
    }
  }))
  // Slow 3G by sum: one 400 ms round trip per six pictures, then the bytes at 400 kbit/s.
  return {
    MB: +(bytes / 1e6).toFixed(3), r2Get: n.get, r2Put: n.put, transforms: n.transforms, d1: n.d1,
    slow3gSeconds: Math.round(bytes * 8 / 400_000 + Math.ceil(paths.length / 6) * 0.4), slowestMs: Math.round(slowest), answers,
  }
}
const row = o => console.log(`ROW ${JSON.stringify(o)}`)
let sizes
let made = 0
/** `count` new pictures, as the list names them. */
async function pictures(count, E) {
  const chat = `chat-bench-${made}`
  await env.DB.prepare('INSERT INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, ?, 1, 2)').bind(chat, ME, 'Photos').run()
  const ids = new Set()
  await env.DB.batch(Array.from({ length: count }, (_, i) => {
    const id = newFileId()
    const s = sizes[i % sizes.length]
    const key = `files/${chat}/${id}`
    ids.add(id)
    stored.set(key, s.object)
    return env.DB.prepare("INSERT INTO chat_files (id, chat_id, kind, path, name, content_type, bytes, sha256, r2_key, state, turn_id, created_at_ms) VALUES (?, ?, 'output', ?, ?, ?, ?, ?, ?, 'saved', ?, ?)")
      .bind(id, chat, `outputs/${i}`, `p${i}`, s.type, s.bytes, 'a'.repeat(64), key, `t_${id}`, 1e12 + made++)
  }))
  const page = await (await send(E, '/api/library?limit=100')).json()
  return page.items.filter(f => ids.has(f.id))
}

beforeAll(async () => {
  await env.DB.prepare("INSERT OR IGNORE INTO members (id, kind, role, status, name, email_norm, created_at_ms) VALUES (?, 'person', 'admin', 'active', 'Ann Lee', 'bench@example.com', 1)").bind(ME).run()
  const names = await (await env.PICS.fetch('https://pics/')).json()
  sizes = await Promise.all(names.map(async name => {
    const body = await (await env.PICS.fetch(`https://pics/${name}`)).arrayBuffer()
    await env.FILES.put(`bench/${name}`, body)
    return { object: `bench/${name}`, bytes: body.byteLength, type: name.endsWith('.png') ? 'image/png' : 'image/jpeg' }
  }))
})

it('measures', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  for (let run = 1; run <= 5; run++) for (const count of [10, 40, 100]) for (const side of run % 2 ? ['before', 'after'] : ['after', 'before']) {
    const E = side === 'after' ? ON : OFF
    const files = await pictures(count, E)
    const paths = files.map(f => (side === 'after' ? f.small : undefined) ?? f.src)
    for (const v of ['first', 'second']) row({ run, pictures: count, side, visit: v, ...await visit(E, paths) })
  }
  // Every transform fails: today's originals, one log line each.
  const files = await pictures(40, ON)
  breakIt = true
  errors.mockClear()
  row({ case: 'every transform fails', pictures: 40, ...await visit(ON, files.map(f => f.small ?? f.src)), logged: errors.mock.calls.length })
  breakIt = false
  // The same pictures asked for by six people at once, before any copy exists.
  const six = await pictures(10, ON)
  row({ case: 'six people, first view at once', pictures: 10, ...await visit(ON, six.flatMap(f => Array(6).fill(f.small ?? f.src))) })
  // The reader leaves after the first bytes of a kept copy, then comes back.
  const cut = await send(ON, six.find(f => f.small).small)
  const reader = cut.body.getReader()
  await reader.read()
  await reader.cancel()
  row({ case: 'cut off mid-read, then again', pictures: 10, ...await visit(ON, six.map(f => f.small ?? f.src)) })
  row({ case: 'an empty Library', pictures: 0, ...await visit(ON, []) })
})
