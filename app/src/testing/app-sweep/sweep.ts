// The app sweep's pages, what's wrong with one, and the smallest answer that makes it so.
import type { Role } from '../../../shared/contract/me'
import { settingsTabs, tabFor } from '../../screens/settings/menu'
import { skillSlug } from '../../state/store-types'
import type { Page } from '../../state/store-types'
import { plainly } from './answers'
import type { Choose } from './answers'
import { openApp } from './app'
import type { Page as Opened } from './app'
import { serverOf } from './promises'
import type { Server } from './promises'

/** A page's address, or null when these answers hold nothing for it to open (an empty list has no first file). */
interface Link {
  (server: Server): string | null
  /** The one role that has the page: the app sends the other to its own page instead. */
  role?: Role
}
/** A Settings page, opened by someone who has it. */
const settingsPage = (tab: string): Link => Object.assign(() => `#/settings/${tab}`, { role: (['admin', 'member'] as const).find(r => tabFor(tab, r === 'admin' ? 'member' : 'admin') !== tab) })
const to = (path: string, id: string | undefined) => (id === undefined ? null : `#/${path}/${encodeURIComponent(id)}`)
/** The app writes a tool's key as it is (`#/tools/mcp:kestrel`). */
const toTool = (key: string | undefined) => (key === undefined ? null : `#/tools/${key}`)

const byAddress = (s: Server) => Object.entries(s('/api/tools', 'tools').details).find(([, d]) => d.connection)?.[0]

/** Every page's addresses. A page added to the app fails the type check here until it has one. */
const LINKS: Record<Page, Record<string, Link>> = {
  today: { 'Today': () => '#/today' },
  chats: { 'New Task': () => '#/chats/new', 'All tasks': () => '#/chats/all', 'a task': s => to('chats', s('/api/chats?limit=50', 'chatList').items[0]?.id) },
  approvals: { 'Approvals': () => '#/approvals' },
  library: { 'Library': () => '#/library', 'a file': s => to('library', s('/api/library?limit=100', 'libraryPage').items[0]?.id) },
  routines: { 'Routines': () => '#/routines', 'a routine': s => to('routines', s('/api/routines', 'routines').routines[0]?.id) },
  activity: { 'Activity': () => '#/activity' },
  apps: { 'Tools': () => '#/tools' },
  app: {
    'a tool': s => toTool(s('/api/tools', 'tools').connected[0]),
    'a tool connected by address': s => toTool(byAddress(s)),
    'Slack': () => '#/tools/slack',
  },
  connect: { 'Add a connector': () => '#/tools/connect', 'a tool being connected': s => to('tools/connect', byAddress(s)?.replace('mcp:', '')) },
  skills: { 'Skills': () => '#/skills' },
  skill: { 'a skill': s => { const [first] = s('/api/skills', 'skills'); return to('skills', first && skillSlug(first.n)) } },
  // Named as when they were Settings pages; App.memory-route.test.ts opens those old addresses.
  memory: { 'Settings, team-memory': () => '#/memory', 'Settings, you-memory': () => '#/memory/you' },
  usage: { 'Usage': () => '#/usage' },
  results: { 'Results': () => '#/results' },
  settings: Object.fromEntries(settingsTabs.map(t => [`Settings, ${t}`, settingsPage(t)])),
}
export const PAGES: [name: string, link: Link][] = Object.values(LINKS).flatMap(l => Object.entries(l))

/** Words no person should ever read: a value the code had none of, or a template nobody filled in. */
const BROKEN = /\bundefined\b|\bnull\b|\bNaN\b|\[object |Invalid Date|\bInfinity\b|\{\w+(?::\w+)?\}/
/** One of our own codes or ids in place of its words: a state such as needs_check, `ac_u3Jd...`, `mcp:kestrel`. */
const CODE = /\b[a-z]+(?:_[a-z]+)+\b|\b[a-z]{1,4}_[A-Za-z0-9_-]{16,}|\bmcp:[a-z]/

/** What's wrong with a page, in a line, or null. */
export function wrongWith(p: Opened): string | null {
  const said = (what: string, pattern: RegExp) => { const l = p.lines.find(x => pattern.test(x)); return l === undefined ? null : `it shows ${what}: "${l.slice(0, 160)}"` }
  return p.problems[0] ?? said('a broken value', BROKEN) ?? said('one of our own codes', CODE)
}

/** Opens a page over the answers `choose` makes: what's wrong with it, or null. */
export async function visit(link: Link, choose: Choose): Promise<string | null> {
  const server = serverOf(choose, link.role)
  const hash = link(server)
  if (hash === null) return null
  return openApp(hash, server).then(wrongWith, (e: unknown) => String(e))
}

/** The fewest of `choose`'s choices that still leave the page wrong: halves them until none can go (delta debugging). */
export async function smallest(link: Link, choose: Choose): Promise<string[]> {
  const made = new Map<string, string>()
  await visit(link, (at, of, hides) => { const i = choose(at, of, hides); if (i !== plainly(at, of, hides)) made.set(at, of[i]!); return i })
  const wrong = async (keep: readonly string[]) => { const kept = new Set(keep); return await visit(link, (at, of, hides) => (kept.has(at) ? choose : plainly)(at, of, hides)) !== null }
  let left = [...made.keys()]
  if (await wrong([])) return []
  // 60 openings is under ten seconds, and what's left by then is short enough to read.
  for (let parts = 2, tries = 0; left.length > 1 && tries < 60;) {
    const size = Math.ceil(left.length / parts)
    const chunks = Array.from({ length: Math.ceil(left.length / size) }, (_, i) => left.slice(i * size, (i + 1) * size))
    let next: string[] | undefined
    for (const c of [...chunks, ...(chunks.length > 2 ? chunks.map(x => left.filter(y => !x.includes(y))) : [])]) {
      tries++
      if (await wrong(c)) { next = c; break }
    }
    if (next) { parts = Math.max(2, next.length < left.length / 2 + 1 ? 2 : parts - 1); left = next } else if (size === 1) break
    else parts = Math.min(left.length, parts * 2)
  }
  return left.map(at => `${at} = ${made.get(at)}`)
}
