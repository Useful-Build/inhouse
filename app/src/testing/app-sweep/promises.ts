// The sweep's server: an answer for each read, made from its schema (answers.ts), with the promises our server keeps that
// a schema can't say (an id in one answer is an id in another). An answer that breaks one can't reach a browser. Before
// adding a promise, find where the server keeps it and name that file; when nothing keeps it, the app has a bug or the
// schema is looser than the truth, and that is what to fix.
import type { z } from 'zod'
import { CAN_KEYS } from '../../../shared/contract/keys'
import type { Can, Role } from '../../../shared/contract/me'
import { TOOL_CATALOG } from '../../../server/api/tools-catalog'
import { PLACES } from '../../agent/http/library'
import { ANSWERS } from '../../agent/http/schemas'
import type { Answer } from '../../agent/http/transport'
import { SLACK_KEY } from '../../shell/tool-route'
import { answer } from './answers'
import type { Choose } from './answers'

type Body<K extends Answer> = z.output<(typeof ANSWERS)[K]>
/** The answer to one read: a path always gets the same one. */
export type Server = <K extends Answer>(path: string, schema: K) => Body<K>
type Promises = { [K in Answer]?: (body: Body<K>, path: string, server: Server) => Body<K> }

const ME = 'm_Kestrel'
const BUILT_IN = TOOL_CATALOG.map(e => e.key)
/** Lists that always hold something, by the place `answers.ts` gives them. */
export const NEVER_EMPTY: ReadonlySet<string> = new Set(['members.items length'])

const under = <T,>(r: Record<string, T>, keys: readonly string[]) => Object.fromEntries(Object.values(r).slice(0, keys.length).map((v, i) => [keys[i]!, v]))

const PROMISES: Promises = {
  // server/api/tools.ts: the lists name built-in tools only (tools-catalog.ts), and a connected one has its date. Every
  // other tool goes by its connection's id and is in no list. The one channel is Slack.
  tools: a => {
    const [builtIn, others] = [Object.values(a.details).slice(0, BUILT_IN.length), Object.values(a.details).slice(BUILT_IN.length)]
    const listed = (l: readonly string[]) => (l.length > 0 ? BUILT_IN.slice(0, builtIn.length) : [])
    const [connected, beingConnected] = [listed(a.connected), listed(a.beingConnected)]
    return {
      ...a, connected, beingConnected, connection: under(a.connection, connected), setup: under(a.setup, beingConnected), readDone: Math.min(a.readDone, connected.length),
      channels: a.channels.slice(0, 1).map(c => ({ ...c, key: SLACK_KEY })),
      catalog: a.catalog.slice(0, BUILT_IN.length).map((c, i) => ({ ...c, k: BUILT_IN[i]! })).filter(c => ![...connected, ...beingConnected].includes(c.k)),
      details: Object.fromEntries([
        ...builtIn.map((d, i) => [BUILT_IN[i]!, { ...d, connection: undefined, ...(connected.length > 0 && { since: d.since ?? a.lastRead.default }) }] as const),
        ...others.flatMap(d => (d.connection ? [[d.connection.id, { ...d, accountId: d.connection.id }] as const] : [])),
      ]),
      ...(a.attachExamples && { attachExamples: a.attachExamples.map(e => ({ ...e, sources: connected })) }),
    }
  },
  // server/api/tool-connections: a connection's page is the one its path names.
  connection: (a, path) => { const id = decodeURIComponent(path.split('/')[4]!); return { ...a, id, slug: id.replace('mcp:', '') } },
  // server/outbox/batch/rows.ts: a step's changes go by their number, 1 and up.
  actionItems: a => ({ ...a, items: a.items.map((x, i) => ({ ...x, n: i + 1 })) }),
  // server/api/members.ts: the team lists the person reading it.
  me: a => ({ ...a, memberId: ME }),
  members: (a, _path, server) => ({ ...a, items: a.items.map((m, i) => (i === 0 ? { ...m, id: ME, role: server('/api/me', 'me').role } : m)) }),
  // server/files/view.ts: a file's place is one the Library lists.
  libraryPage: a => ({ ...a, items: a.items.map((f, i) => ({ ...f, place: PLACES[i % PLACES.length]!.id })) }),
  // server/api/chats.ts: a list holds no deleted chat, and a chat's page says of it what the list does.
  chatList: a => ({ ...a, items: a.items.map(c => ({ ...c, deleted: false })), ...(a.pinned && { pinned: a.pinned.map(c => ({ ...c, deleted: false })) }) }),
  chatPage: (a, path, server) => {
    const id = decodeURIComponent(path.split('?')[0]!.split('/')[3]!)
    return { ...a, chat: server('/api/chats?limit=50', 'chatList').items.find(c => c.id === id) ?? { ...a.chat, id } }
  },
}

/** Who asks, for a page only one role has: an Admin may do everything `can` names and a Member nothing (server/auth/matrix.test.ts). */
const seenAs = (me: Body<'me'>, role: Role): Body<'me'> => ({ ...me, role, can: Object.fromEntries(CAN_KEYS.map(k => [k, role === 'admin'])) as Can })

/** A server whose every answer is made by `choose`. `role`: the person asking has this one, whatever `choose` says. */
export function serverOf(choose: Choose, role?: Role): Server {
  const given = new Map<string, unknown>()
  const server = (path: string, schema: Answer): unknown => {
    if (given.has(path)) return given.get(path)
    const made = answer(ANSWERS[schema], schema, (at, of, hides) => (NEVER_EMPTY.has(at) ? 0 : choose(at, of, hides)))
    const keep = PROMISES[schema] as ((body: unknown, path: string, server: Server) => unknown) | undefined
    const kept = keep ? keep(made, path, server as Server) : made
    const body = schema === 'me' && role ? seenAs(kept as Body<'me'>, role) : kept
    // A list ends: the page after the first is the last, and holds nothing the first one did.
    given.set(path, /[?&](?:cursor=|after=[1-9])/.test(path)
      ? { ...Object.fromEntries(Object.entries(body as object).map(([k, v]) => [k, Array.isArray(v) ? [] : v as unknown])), nextCursor: null, next: undefined } : body)
    return given.get(path)
  }
  return server as Server
}
