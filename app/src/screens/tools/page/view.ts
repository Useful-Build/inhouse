// What a tool connected by address shows its people (Stage 1 M4-U2a; mockup set 2, screen 3A: status by the name and one notice).
// The pure rules, apart from React so a test can pin each: who is looking, what the status says, which one notice shows and what it
// asks of the person, and who may do the credential step. Every line is ours, from the hub's state word; nothing the tool says.
import type { ConnectionTool } from '../../../agent/types'
import type { ToolConnectionDetail } from '../../../../shared/contract/tools'

/** Who is looking: the Inhouse team connects and reviews, an Admin may give a login only when the team prepared it for them, a Member reads. */
export type Who = 'team' | 'admin' | 'member'

/**
 * The person from what the server says they may do (`can`), not from a role's name (the Tools page's own rule). One exception, the
 * demo's (Stage 1 M4-U2b): its sample Admin may do everything (`editTechnical` too, call 10), yet is an Admin, who sees only what a
 * brand's people see (D3). So when the role is known and isn't the Inhouse team's, the technical right alone doesn't make a person
 * the team. The product's Admin never has it, so nothing changes there.
 */
export function whoIs(can: { editTechnical: boolean; editBrandSettings: boolean } | null | undefined, role?: string): Who {
  if (!can) return 'member'
  return can.editTechnical && (role === undefined || role === 'inhouse') ? 'team' : can.editBrandSettings ? 'admin' : 'member'
}

export type State = ToolConnectionDetail['state']

/**
 * What each state of the hub means for the page. (A table, not comparisons: the app's icon check reads every quoted word with an
 * underscore as an icon name, and a state word isn't one.)
 * `waits`: the credential it waits for on that path. `worked`: it has been connected, so the Tools list files it under Connected.
 * `lost`: it worked and now doesn't (the one notice). `review`: signed in, the Inhouse team confirms the tools next.
 */
const STATE: Record<State, { waits: 'signin' | 'key' | null; worked: boolean; lost: 'login' | 'key' | 'down' | null; review: boolean; first: boolean }> = {
  waiting_signin: { waits: 'signin', worked: false, lost: null, review: false, first: true },
  waiting_key: { waits: 'key', worked: false, lost: null, review: false, first: true },
  needs_review: { waits: null, worked: false, lost: null, review: true, first: false },
  live: { waits: null, worked: true, lost: null, review: false, first: false },
  sign_in_again: { waits: 'signin', worked: true, lost: 'login', review: false, first: false },
  needs_key: { waits: 'key', worked: true, lost: 'key', review: false, first: false },
  unavailable: { waits: null, worked: true, lost: 'down', review: false, first: false },
}

/** Which credential the connection waits for now, or null when it waits for none (a path with no login never does, and a key never waits for a sign-in). */
export function waitingFor(c: Pick<ToolConnectionDetail, 'state' | 'path'>): 'signin' | 'key' | null {
  const w = STATE[c.state].waits
  return w !== null && c.path === w ? w : null
}

/** Whether this person may do the step now: an Admin only on a connection prepared for them, while it waits (the hub refuses otherwise). */
export const adminSteps = (who: Who, c: Pick<ToolConnectionDetail, 'state' | 'path' | 'adminMaySignIn'>): boolean =>
  who === 'admin' && c.adminMaySignIn && waitingFor(c) !== null

/** A state the person has to hear about: something was working, or is waiting on them, and now isn't. */
export const needsAttention = (who: Who, c: Pick<ToolConnectionDetail, 'state' | 'path' | 'adminMaySignIn'>): boolean =>
  STATE[c.state].lost !== null || adminSteps(who, c)

/** The Tools list puts a tool that has worked under Connected, and one still being set up under Being connected. */
export const isConnected = (state: State): boolean => STATE[state].worked

/** How a tool that worked stopped: its login ended, its key was refused, or its tools can't be read now. Null while it works or was never connected. */
export const lostOf = (state: State): 'login' | 'key' | 'down' | null => STATE[state].lost

/** Signed in, and the Inhouse team confirms its tools next. */
export const isReview = (state: State): boolean => STATE[state].review

/** The tag by the name. */
export function statusOf(who: Who, c: Pick<ToolConnectionDetail, 'state' | 'path' | 'adminMaySignIn'>, paused: boolean): string {
  const s = STATE[c.state]
  if (s.lost === 'login') return 'Sign in again'
  if (s.lost === 'key') return 'Needs a new key'
  if (s.lost === 'down') return 'Unavailable'
  if (s.worked) return paused ? 'Access paused' : 'Connected'
  if (s.review) return who === 'team' ? 'Needs review' : 'Being connected'
  return adminSteps(who, c) ? 'Waiting for you' : 'Being connected'
}

/** What a notice asks of the person. `credential` is the Admin's own step (the sign-in or the key, here on the page); `team` opens the Inhouse team's ladder. */
export type Ask = 'credential' | 'team' | 'none'

export interface Notice {
  /** The icon, from the app's set. */
  icon: string
  title: string
  text: string
  /** What the person does about it: the words on the button, or a plain line when it isn't theirs to do. */
  ask: Ask
  /** The button's words (for `credential` and `team`). */
  action: string | null
  /** When it isn't theirs: who does, in a plain line. */
  who: string | null
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many)

/**
 * The one notice the page shows, or null when all is well (a connected tool says nothing). The Admin's first step is a card of its own
 * (`yourStep`), not a notice. Words: what stopped, what it means for the agent, what to do; no dates the page doesn't hold.
 */
export function noticeOf(who: Who, c: Pick<ToolConnectionDetail, 'state' | 'path' | 'adminMaySignIn' | 'changed'>, name: string): Notice | null {
  const mine = adminSteps(who, c)
  const askFor = (action: string): Pick<Notice, 'ask' | 'action' | 'who'> =>
    mine ? { ask: 'credential', action, who: null }
      : who === 'team' ? { ask: 'team', action, who: null }
        : { ask: 'none', action: null, who: who === 'member' && c.adminMaySignIn ? 'Ask an admin.' : 'Ask your Inhouse team.' }
  const lost = STATE[c.state].lost
  if (lost === 'login') return { icon: 'link_off', title: `${name}'s sign-in ended`, text: `Your agent can't read ${name} until someone signs in again. It picks up where it left off.`, ...askFor('Sign in again') }
  if (lost === 'key') return { icon: 'shield_lock', title: `${name} stopped accepting the saved key`, text: `Your agent can't read ${name} until there's a new key. Add one from ${name}'s settings and it picks up where it left off.`, ...askFor('Add a new key') }
  if (lost === 'down') return { icon: 'hourglass_empty', title: `${name} isn't answering`, text: `Your agent can't use ${name} until its tools can be read again. We try again each time the agent needs it.`, ask: 'none', action: null, who: null }
  if (c.state === 'live' && c.changed > 0) {
    const n = c.changed
    return {
      icon: 'block',
      title: `${n === 1 ? 'One tool' : `${n} tools`} changed, so ${n === 1 ? "it's" : "they're"} hidden`,
      text: `${name} changed ${plural(n, 'how a tool works', 'how some tools work')}. Your agent won't use ${plural(n, 'it', 'them')} until your Inhouse team checks the change. Everything else works as before.`,
      ...(who === 'team' ? { ask: 'team' as const, action: 'Review the change', who: null } : { ask: 'none' as const, action: null, who: 'Ask your Inhouse team to review it.' }),
    }
  }
  return null
}

/** What the page says while the connection is being set up and nothing is the viewer's to do. Null when a step or a notice speaks instead. */
export function settingUp(who: Who, c: Pick<ToolConnectionDetail, 'state' | 'path' | 'adminMaySignIn'>, name: string): { title: string; text: string } | null {
  const s = STATE[c.state]
  if (s.review) {
    return who === 'team'
      ? { title: 'Review the tools to finish', text: `${name} is signed in. Check what each tool does and mark the reads. Your agent reads nothing until you do.` }
      : { title: 'Your Inhouse team reviews its tools next', text: `${name} is signed in. Your agent reads nothing until the team has checked what each tool does.` }
  }
  if (s.first) {
    if (adminSteps(who, c)) return null
    return who === 'team'
      ? { title: `Finish connecting ${name}`, text: s.waits === 'key' ? 'It waits for its API key.' : 'It waits for a sign-in.' }
      : { title: 'Your Inhouse team is setting this up', text: "It shows here as connected when it's ready. There's nothing for you to do." }
  }
  return null
}

/** A tool as a row on the page: what it does for the agent, by the confirmed mark and whether it's hidden. */
export type RowTag = 'On' | 'Asks first' | 'Off' | 'Hidden' | 'Not used' | 'Waiting for review'
export interface AbilityRow { name: string; title: string; text: string; icon: string; tag: RowTag; held: string | null }

/** What a row's tag says while the connection can't be read: the tool is held, not off. */
const HELD: Record<'login' | 'key' | 'down', string> = { login: 'Waiting for a sign-in', key: 'Waiting for a new key', down: 'Unavailable now' }

/** The rows of "what your agent can do", in the order a person reads them: reads, then writes that ask first, then what's held back. */
export function abilityRows(tools: readonly ConnectionTool[], state: State): AbilityRow[] {
  const lost = STATE[state].lost
  const held = lost !== null ? HELD[lost] : null
  const rows = tools.map((t): AbilityRow & { order: number } => {
    const text = t.description.trim() !== '' ? t.description : t.title ?? ''
    const title = t.title !== null && t.title.trim() !== '' ? t.title : t.name
    const base = { name: t.name, title, text, held }
    if (t.hidden === 'changed') return { ...base, icon: 'block', tag: 'Hidden', order: 3, text: 'Hidden since it changed. Your Inhouse team checks it first.', held: null }
    if (t.hidden === 'gone') return { ...base, icon: 'block', tag: 'Not used', order: 4, text: "The tool isn't offered any more.", held: null }
    if (t.hidden === 'rejected') return { ...base, icon: 'block', tag: 'Not used', order: 4, text: "We can't use this tool as it's written.", held: null }
    if (t.mode === 'read') return { ...base, icon: 'visibility', tag: 'On', order: 0 }
    if (t.mode === 'write') return { ...base, icon: 'edit', tag: 'Asks first', order: 1, text: text !== '' ? text : 'An admin approves each use.' }
    if (t.mode === 'new') return { ...base, icon: 'hourglass_empty', tag: 'Waiting for review', order: 2 }
    return { ...base, icon: 'block', tag: 'Off', order: 4 }
  })
  return rows.sort((a, b) => a.order - b.order || a.title.localeCompare(b.title)).map(({ order: _o, ...r }) => r)
}

/** Two letters for the tile: the first letters of the first two words, else the first two letters. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(w => w !== '')
  const letters = words.length > 1 ? `${words[0]![0]}${words[1]![0]}` : (words[0] ?? '').slice(0, 2)
  return letters.toUpperCase()
}

/**
 * Stage 2 S-40: the tool page's one approvals row, in words. An Admin (or the Inhouse team) may mark one tool connected by
 * address "members can approve" (`t:mcp_member_approve`); a Member reads where it stands. Either way each change still shows
 * its card, every time. `elsewhere` is the name of another connected tool that holds the mark now (turning it on here moves
 * it), or null.
 */
export function membersApproveWords(name: string, on: boolean, mayChange: boolean, elsewhere: string | null): { title: string; text: string } {
  if (mayChange) {
    // PR #915 round 1 (Sonnet L5): the mark covers every change in this tool, not one kind of change.
    if (on) return { title: 'Members can approve changes', text: `Every change a member asks for in ${name} is theirs to approve, each from its own card.` }
    return {
      title: 'Members can approve changes',
      text: `Off: an admin approves every change in ${name}. ${elsewhere !== null ? `Turning this on moves it here from ${elsewhere}.` : 'On, members approve every change they ask for here.'}`,
    }
  }
  return on
    ? { title: 'You can approve changes', text: `You approve your own changes in ${name}. Each one still shows its card first.` }
    : { title: 'An admin approves changes', text: `Each change in ${name} waits for an admin's OK.` }
}
