// The lists the any-order property holds to the server's truth (answers-in-any-order.property.test.ts), one row each: what
// the server keeps, its reads and writes, and how to see the list in the client. A new list is a new row.
import { chatEntries } from '../../../state/store-types'
import type { ChatEntry, GetUi } from '../../../state/store-types'
import { startedChats } from '../../../state/store-started'
import { instantOf } from '../../../lib/format'
import type { RefreshList } from '../../types'
import type { HttpAgent } from '../client'
import { chatRow, iso, ME_ID, record } from './fake-server'
import type { List, Rec, Shown, Write } from './model-server'

const id22 = (prefix: string, k: string) => `${prefix}_${k.repeat(22)}`
const rec = (id: string, o: Partial<Rec> = {}): Rec => ({ id, rev: 1, gone: false, on: false, text: '', ...o })
const odd = (n: number) => n % 2 === 1
const live = (recs: readonly Rec[]) => recs.filter(r => !r.gone)
const dead = (recs: readonly Rec[]) => recs.filter(r => r.gone)
const page = (items: unknown[]) => ({ items, nextCursor: null })
const remove = (o: Omit<Write, 'body' | 'words' | 'set'>): Write => ({ body: () => ({}), words: () => 'delete', set: () => ({ gone: true }), ...o })
const restore = (o: Omit<Write, 'body' | 'words' | 'set'>): Write => ({ body: () => ({}), words: () => 'restore', set: () => ({ gone: false }), ...o })
/** A switch: `field` in the body turns it on or off. */
const flip = (field: string, words: string, o: Omit<Write, 'body' | 'words' | 'set'>): Write =>
  ({ body: n => ({ [field]: odd(n) }), words: b => `${words} ${b[field] === true ? 'on' : 'off'}`, set: b => ({ on: b[field] === true }), ...o })

// ---------- chats, as the sidebar lists them ----------

/** The chats started in each tab, kept by the store's own code. */
const started = new WeakMap<HttpAgent, { list: () => ChatEntry[]; start: (c: ChatEntry) => void; again: (id: string) => void }>()
function startedIn(agent: HttpAgent) {
  const have = started.get(agent)
  if (have) return have
  let ui = { started: [] as ChatEntry[] } as ReturnType<GetUi>
  const { createChat, createAgain } = startedChats(p => { ui = { ...ui, ...(typeof p === 'function' ? p(ui) : p) } }, () => ui)
  const made = { list: () => ui.started, start: (c: ChatEntry) => { ui = { ...ui, started: [c, ...ui.started] }; createChat(c) }, again: createAgain }
  started.set(agent, made)
  return made
}
const chat = (r: Rec) => chatRow(r.id, { title: r.text, customTitle: r.text, pinned: r.on, deleted: r.gone, rev: r.rev })
const chats: List<'chat'> = {
  noun: 'chat', resource: 'chat', writesDeleted: true, repeats: 'change nothing',
  seed: [rec('c1', { text: 'Stock' }), rec('c2', { text: 'Orders', on: true }), rec('c3', { text: 'Returns' })],
  reads: {
    'GET /api/chats': recs => ({ ...page(live(recs).map(chat)), pinned: [] }),
    'GET /api/chats/:id': (recs, id) => { const r = recs.find(x => x.id === id); return r && { chat: chat(r), messages: [], files: [], nextCursor: null, runs: [] } },
  },
  one: chat,
  writes: [
    remove({ route: 'POST /api/chats/delete', batch: true, tab: (a, id) => a.deleteChats([id]) }),
    restore({ route: 'POST /api/chats/restore', batch: true, tab: (a, id) => a.restoreChats([id]) }),
    { route: 'PUT /api/chats/:id/title', body: n => ({ title: `Name ${n}` }), words: b => `rename to "${String(b.title)}"`, set: b => ({ text: String(b.title) }), tab: (a, id, b) => a.renameChat(id, String(b.title)) },
    flip('pinned', 'pin', { route: 'PUT /api/chats/:id/pin', tab: (a, id, b) => a.pinChat(id, b.pinned === true) }),
    {
      route: 'POST /api/chats', makes: true, only: [''], body: n => ({ id: `new${n}`, title: `Question ${n}` }), words: () => 'start', set: b => ({ text: String(b.title) }),
      tab: async (a, _id, b) => { if (!startedIn(a).list().some(c => c.id === b.id) && !a.allChatIds().includes(String(b.id))) startedIn(a).start({ id: String(b.id), title: String(b.title), at: instantOf(1000) }) },
    },
  ],
  pages: {
    'opens a chat': (a, id) => a.getChat(id),
    // A send into a chat whose start failed starts it again first.
    'presses Try again': a => { for (const c of startedIn(a).list()) startedIn(a).again(c.id) },
  },
  shown: a => chatEntries(a.read(), startedIn(a).list(), a.getSnapshot()).map(c => ({ id: c.id, says: `"${c.title}"${c.pinned ? ', pinned' : ''}` })),
  // A chat started here that no answer ever told of stays listed, whatever the server has: the next message in it starts it
  // again. After only a read that may have been dropped, the app's own mark (`made`) says whether it was.
  truth: (recs, a, heard, unsure) => [
    ...live(recs).map(r => ({ id: r.id, says: `"${r.text}"${r.on ? ', pinned' : ''}` })),
    ...startedIn(a).list().filter(c => !heard.has(c.id) || (unsure?.has(c.id) && !c.made)).map(c => ({ id: c.id, says: `"${c.title}"` })),
  ],
}

// ---------- the Library, both sides ----------

const file = (r: Rec) => ({
  id: r.id, name: `${r.text}.csv`, type: 'CSV', kind: 'documents', place: 'chats', from: 'From a task by Ann Lee', by: 'Inhouse agent', madeByAgent: true, size: '4 B',
  at: iso(1000), rev: r.rev, canDelete: true, ...(r.gone ? { deletedAt: iso(2000) } : {}),
})
const leave = new WeakMap<HttpAgent, () => void>()
const library: List<'library'> = {
  noun: 'file', resource: 'library', repeats: 'change nothing',
  seed: [rec(id22('f', 'A'), { text: 'stock' }), rec(id22('f', 'B'), { text: 'orders' }), rec(id22('f', 'C'), { text: 'returns', gone: true })],
  reads: { 'GET /api/library': (recs, _id, q) => page((q.get('deleted') === '1' ? dead(recs) : live(recs)).map(file)) },
  one: file,
  writes: [
    remove({ route: 'POST /api/library/delete', batch: true, tab: (a, id) => a.deleteFiles([id]) }),
    restore({ route: 'POST /api/library/restore', batch: true, tab: (a, id) => a.restoreFiles([id]) }),
  ],
  open: a => { if (!leave.has(a)) leave.set(a, a.showLibrary()) },
  pages: {
    'opens Recently deleted': a => a.loadDeletedFiles(),
    'leaves the Library': a => { leave.get(a)?.(); leave.delete(a) },
    'opens the Library': a => library.open!(a),
  },
  trash: a => a.loadDeletedFiles(),
  shown: a => [...a.listFiles().map(f => ({ id: f.id, says: 'listed', rev: f.rev })), ...a.listDeletedFiles().map(f => ({ id: f.id, says: 'deleted', rev: f.rev }))],
  truth: recs => recs.map(r => ({ id: r.id, says: r.gone ? 'deleted' : 'listed' })),
}

// ---------- settings and switches ----------

const PERSONAL = ['g:theme', 'm:learn', 'g:name']
const BRAND = ['b:name', 'm:ask', 'g:tz']
const settingOf = (r: Rec) => record(r.id, r.text === '' ? r.on : r.text, r.rev)
const setting = (scope: 'personal' | 'brand', key: string): Write => {
  const values = key === 'g:theme' ? ['Light', 'Dark', 'System'] : key.endsWith(':name') ? ['Acme', 'Birch', 'Cedar'] : [false, true]
  return {
    route: `PUT /api/settings/${scope}/:key`, only: [key], body: n => ({ value: values[n % values.length] }), words: b => `set to ${String(b.value)}`,
    set: b => (typeof b.value === 'boolean' ? { on: b.value } : { text: String(b.value) }),
    tab: (a, id, b) => (typeof b.value === 'boolean' ? a.setToggle(id, b.value) : a.setSetting(id, String(b.value))),
  }
}
const settings: List<'meta'> = {
  noun: 'setting', resource: 'meta',
  seed: [rec('g:theme', { text: 'System' }), rec('m:learn'), rec('g:name', { text: 'Sam' }), rec('b:name', { text: 'Northwind' }), rec('m:ask', { on: true }), rec('g:tz', { text: 'UTC' })],
  reads: {
    'GET /api/settings/personal': recs => ({ items: recs.filter(r => PERSONAL.includes(r.id)).map(settingOf) }),
    'GET /api/settings/brand': recs => ({ items: recs.filter(r => BRAND.includes(r.id)).map(settingOf) }),
  },
  one: settingOf,
  writes: [...PERSONAL.map(k => setting('personal', k)), setting('brand', 'b:name'), setting('brand', 'm:ask')],
  shown: a => { const s = a.getSnapshot(); return [...Object.entries(s.settings), ...Object.entries(s.toggles)].map(([id, v]) => ({ id, says: String(v) })) },
  truth: recs => recs.map(r => ({ id: r.id, says: r.text === '' ? String(r.on) : r.text })),
}

// ---------- the team ----------

const member = (r: Rec) => ({ id: r.id, name: r.text, email: `${r.text.toLowerCase()}@example.test`, title: null, role: r.on ? 'admin' : 'member', status: r.gone ? 'removed' : 'active', photo: null, rev: r.rev })
const members: List<'members'> = {
  noun: 'member', resource: 'members',
  seed: [rec(ME_ID, { text: 'Sam', on: true }), rec('m_Dana', { text: 'Dana' }), rec('m_Eli', { text: 'Eli', on: true })],
  reads: { 'GET /api/members': recs => page(recs.map(member)) },
  one: member,
  writes: [
    { route: 'PUT /api/members/:id/role', only: ['m_Dana', 'm_Eli'], body: n => ({ role: odd(n) ? 'admin' : 'member' }), words: b => `make ${String(b.role)}`, set: b => ({ on: b.role === 'admin' }), tab: (a, id, b) => a.setMemberRole(id, b.role === 'admin' ? 'admin' : 'member') },
    remove({ route: 'DELETE /api/members/:id', only: ['m_Dana', 'm_Eli'], tab: (a, id) => a.removeMember(id) }),
  ],
  shown: a => a.read().people.members.map(m => ({ id: m.id, says: `${m.role}, ${m.status}`, rev: m.rev })),
  truth: recs => recs.map(member).map(m => ({ id: m.id, says: `${m.role}, ${m.status}` })),
}

// ---------- routines ----------

const routine = (r: Rec) => ({ id: r.id, name: r.text, what: 'Checks the store.', freq: 'Daily', day: '', time: { hour: 8, minute: 0 }, next: iso(9000), need: 0, rev: r.rev })
const routines: List<'routines'> = {
  noun: 'routine', resource: 'routines',
  seed: [rec(id22('rt', 'A'), { text: 'Stock', on: true }), rec(id22('rt', 'B'), { text: 'Orders' }), rec(id22('rt', 'C'), { text: 'Returns', on: true, gone: true })],
  reads: { 'GET /api/routines': recs => ({ routines: live(recs).map(routine), deleted: dead(recs).map(routine), enabled: Object.fromEntries(recs.map(r => [r.id, r.on])) }) },
  one: r => ({ routine: routine(r), enabled: r.on }),
  writes: [
    remove({ route: 'POST /api/routines/:id/delete', tab: (a, id) => a.deleteRoutine(id) }),
    restore({ route: 'POST /api/routines/:id/restore', tab: (a, id) => a.restoreRoutine(id) }),
    flip('on', 'switch', { route: 'PUT /api/routines/:id/enabled', tab: (a, id, b) => a.setToggle(`r:${id}`, b.on === true) }),
  ],
  shown: a => {
    const d = a.read()
    const s = a.getSnapshot()
    return [...d.routines, ...(d.deletedRoutines ?? [])].map(r => ({ id: r.id, says: `${s.routinesDeleted[r.id] ? 'deleted' : 'listed'}, ${s.toggles[`r:${r.id}`] ? 'on' : 'off'}`, rev: r.rev }))
  },
  truth: recs => recs.map(r => ({ id: r.id, says: `${r.gone ? 'deleted' : 'listed'}, ${r.on ? 'on' : 'off'}` })),
}

// ---------- memory: a person's own lines ----------

const line = (r: Rec) => ({ key: r.id, text: r.text, source: 'A task', rev: r.rev, scope: 'person', ...(r.gone ? { forgotten: true } : {}) })
const memory: List<'memory'> = {
  noun: 'line', resource: 'memory', repeats: 'conflict', tellsFailure: true,
  seed: [rec(id22('mem', 'A'), { text: 'Likes tables' }), rec(id22('mem', 'B'), { text: 'Works in Oslo' })],
  reads: { 'GET /api/memory': recs => ({ team: [], personal: live(recs).map(line) }) },
  one: line,
  writes: [true, false].map((forgotten): Write => ({
    route: 'PUT /api/memory/personal/:id/forgotten', body: () => ({ forgotten }), words: b => (b.forgotten === true ? 'forget' : 'undo the forget'),
    set: b => ({ gone: b.forgotten === true }), tab: (a, id) => a.forgetMemory(id, forgotten),
  })),
  pages: { 'opens Memory': a => a.refreshMemory() },
  shown: a => a.read().memory.personal.filter(l => !a.getSnapshot().forgot[l.key]).map(l => ({ id: l.key, says: 'listed', rev: l.rev })),
  truth: recs => live(recs).map(r => ({ id: r.id, says: 'listed' })),
}

// ---------- the bell ----------

const notifications: List<'notifications'> = {
  noun: 'notice', resource: 'notifications', oneLane: true,
  seed: [rec('n1', { on: true }), rec('n2', { on: true }), rec('n3')],
  reads: { 'GET /api/notifications': recs => ({ items: recs.map(r => ({ id: r.id, icon: 'sort', text: 'The store check ran.', who: 'Inhouse agent', at: iso(1000), unread: r.on, link: { to: 'page', page: 'today' } })) }) },
  one: () => ({}),
  writes: [{ route: 'POST /api/notifications/read', body: () => ({}), words: () => 'read', set: () => ({ on: false }), tab: (a, id) => a.markNoticesRead([id]) }],
  shown: a => a.listNotifications().map(n => ({ id: n.id, says: n.unread ? 'unread' : 'read' })),
  truth: recs => recs.map(r => ({ id: r.id, says: r.on ? 'unread' : 'read' })),
}

// ---------- tools ----------

const tools: List<'tools'> = {
  noun: 'tool', resource: 'tools',
  seed: [rec('mcp:mail'), rec('mcp:desk', { on: true })],
  reads: {
    'GET /api/tools': recs => ({
      connected: recs.map(r => r.id), channels: [], beingConnected: [], lastRead: { default: iso(1000) }, catalog: [], connection: {}, setup: {}, readDone: recs.length,
      details: Object.fromEntries(recs.map(r => [r.id, { name: r.id, desc: '', ex: [], read: '', draft: '', run: '', conn: '', site: '', accountId: r.id, paused: r.on }])),
    }),
  },
  one: r => ({ paused: r.on }),
  writes: [flip('paused', 'pause', { route: 'PUT /api/tools/:accountId/paused', tab: (a, id, b) => a.setToolPaused(id, b.paused === true) })],
  shown: a => Object.entries(a.read().tools.details).map(([id, d]) => ({ id, says: d.paused ? 'paused' : 'read' })),
  truth: recs => recs.map(r => ({ id: r.id, says: r.on ? 'paused' : 'read' })),
}

// ---------- skills ----------

const skill = (r: Rec) => ({ n: r.text, d: 'How we write.', icon: 'sort', need: 0, by: 'Sam Mercer', used: '', mine: true, updatedAt: iso(1000), id: r.id, rev: r.rev, canChange: true, visibility: r.on ? 'team' : 'private', madeByMe: true, makerLeft: false })
const skills: List<'skills'> = {
  noun: 'skill', resource: 'skills', readsMayGoBack: true,
  seed: [rec(id22('bs', 'A'), { text: 'tone' }), rec(id22('bs', 'B'), { text: 'refunds', on: true })],
  reads: {
    'GET /api/skills': recs => live(recs).map(skill),
    'GET /api/skills/:name': (recs, name) => { const r = live(recs).find(x => x.text === name); return r && { body: `Words of ${name}, version ${r.rev}`, tools: [], updatedAt: iso(1000), id: r.id, rev: r.rev, visibility: r.on ? 'team' : 'private' } },
  },
  one: skill,
  writes: [
    {
      route: 'POST /api/skills/brand/:id/sharing', body: n => ({ visibility: odd(n) ? 'team' : 'private' }), words: b => `share with ${b.visibility === 'team' ? 'the team' : 'nobody'}`, set: b => ({ on: b.visibility === 'team' }),
      tab: (a, id, b) => a.setSkillSharing(nameOf(a, id), b.visibility === 'team' ? 'team' : 'private'),
    },
    remove({ route: 'POST /api/skills/brand/:id/delete', tab: (a, id) => a.deleteSkill(nameOf(a, id)) }),
  ],
  pages: { 'opens a skill': (a, id) => a.loadSkill(nameOf(a, id)) },
  shown: a => a.read().skills.map((s): Shown => ({ id: s.id!, says: s.visibility!, rev: s.rev! })),
  truth: recs => live(recs).map(r => ({ id: r.id, says: r.on ? 'team' : 'private' })),
}
const nameOf = (a: HttpAgent, id: string) => a.read().skills.find(s => s.id === id)?.n ?? ''

export const LISTS = { chats, library, settings, members, routines, memory, notifications, tools, skills }
/** The lists with no row, each with its reason. A list in neither place doesn't type-check. */
export const NOT_MODELLED: Record<Exclude<RefreshList, (typeof LISTS)[keyof typeof LISTS]['resource']>, string> = {
  problems: "Today's cards are worked out by the server from drafts, checks and fixes: a card isn't one record with one switch",
  activity: 'the tab only reads it: nothing here writes a line',
  usage: 'the tab only reads it: nothing here writes the spending',
  audit: 'the tab only reads it: nothing here writes a line',
}
