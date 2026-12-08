// What a tool connected by address shows its people: status by the name and one notice.
// The pure rules, apart from React so a test can pin each: who is looking, what the status says, which one notice shows and what it
// asks of the person. Every line is ours, from the hub's state word; nothing the tool says.
import type { ConnectionTool } from '../../../agent/types'
import type { ToolConnectionDetail } from '../../../../shared/contract/tools'

/**
 * Where a personal connection's files go: the Library is the team's, so a file the agent saves from someone's own tool is
 * the team's to see. Said when "Only me" is picked and on that tool's page.
 */
export const LIBRARY_NOTE = 'Files your Inhouse agent saves from this tool are in Library, where your team can see them.'

/** Who is looking: an Admin connects and reviews, a Member reads. */
export type Who = 'admin' | 'member'

/** The person from what the server says they may do (`can`), not from a role's name (the Tools page's own rule). */
export function whoIs(can: { editTechnical: boolean } | null | undefined): Who {
  return can?.editTechnical === true ? 'admin' : 'member'
}

export type State = ToolConnectionDetail['state']

/**
 * What each state of the hub means for the page. (A table, not comparisons: the app's icon check reads every quoted word with an
 * underscore as an icon name, and a state word isn't one.)
 * `waits`: the credential it waits for on that path. `worked`: it has been connected, so the Tools list files it under Connected.
 * `lost`: it worked and now doesn't (the one notice). `review`: signed in, an Admin confirms the tools next.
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

/** A state the person has to hear about: something was working and now isn't. */
export const needsAttention = (c: Pick<ToolConnectionDetail, 'state'>): boolean => STATE[c.state].lost !== null

/** The Tools list puts a tool that has worked under Connected, and one still being set up under Being connected. */
export const isConnected = (state: State): boolean => STATE[state].worked

/** How a tool that worked stopped: its login ended, its key was refused, or its tools can't be read now. Null while it works or was never connected. */
export const lostOf = (state: State): 'login' | 'key' | 'down' | null => STATE[state].lost

/** Signed in, and an Admin confirms its tools next. */
export const isReview = (state: State): boolean => STATE[state].review

/** The tag by the name. */
export function statusOf(who: Who, c: Pick<ToolConnectionDetail, 'state'>, paused: boolean): string {
  const s = STATE[c.state]
  if (s.lost === 'login') return 'Sign in again'
  if (s.lost === 'key') return 'Needs a new key'
  if (s.lost === 'down') return 'Unavailable'
  if (s.worked) return paused ? 'Access paused' : 'Connected'
  if (s.review) return who === 'admin' ? 'Needs review' : 'Being connected'
  return 'Being connected'
}

/** What a notice asks of the person. `admin` opens the Admin's connect ladder. */
export type Ask = 'admin' | 'none'

export interface Notice {
  /** The icon, from the app's set. */
  icon: string
  title: string
  text: string
  /** What the person does about it: the words on the button, or a plain line when it isn't theirs to do. */
  ask: Ask
  /** The button's words (for `admin`). */
  action: string | null
  /** When it isn't theirs: who does, in a plain line. */
  who: string | null
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many)

/**
 * The one notice the page shows, or null when all is well (a connected tool says nothing). Words: what stopped, what it means for
 * the agent, what to do; no dates the page doesn't hold.
 */
export function noticeOf(who: Who, c: Pick<ToolConnectionDetail, 'state' | 'changed'>, name: string): Notice | null {
  const askFor = (action: string): Pick<Notice, 'ask' | 'action' | 'who'> =>
    who === 'admin' ? { ask: 'admin', action, who: null } : { ask: 'none', action: null, who: 'Ask an admin.' }
  const lost = STATE[c.state].lost
  if (lost === 'login') return { icon: 'link_off', title: `${name}'s sign-in ended`, text: `Your Inhouse agent can't read ${name} until someone signs in again. It picks up where it left off.`, ...askFor('Sign in again') }
  if (lost === 'key') return { icon: 'shield_lock', title: `${name} stopped accepting the saved key`, text: `Your Inhouse agent can't read ${name} until there's a new key. Add one from ${name}'s settings and it picks up where it left off.`, ...askFor('Add a new key') }
  if (lost === 'down') return { icon: 'hourglass_empty', title: `${name} isn't answering`, text: `Your Inhouse agent can't use ${name} until its tools can be read again. We try again each time the agent needs it.`, ask: 'none', action: null, who: null }
  if (c.state === 'live' && c.changed > 0) {
    const n = c.changed
    return {
      icon: 'block',
      title: `${n === 1 ? 'One tool' : `${n} tools`} changed, so ${n === 1 ? "it's" : "they're"} hidden`,
      text: `${name} changed ${plural(n, 'how a tool works', 'how some tools work')}. Your Inhouse agent won't use ${plural(n, 'it', 'them')} until an admin checks the change. Everything else works as before.`,
      ...(who === 'admin' ? { ask: 'admin' as const, action: 'Review the change', who: null } : { ask: 'none' as const, action: null, who: 'Ask an admin to review it.' }),
    }
  }
  return null
}

/** What the page says while the connection is being set up. Null when a notice speaks instead. */
export function settingUp(who: Who, c: Pick<ToolConnectionDetail, 'state'>, name: string): { title: string; text: string } | null {
  const s = STATE[c.state]
  if (s.review) {
    return who === 'admin'
      ? { title: 'Review the tools to finish', text: `${name} is signed in. Check what each tool does and mark the reads. Your Inhouse agent reads nothing until you do.` }
      : { title: 'An admin reviews its tools next', text: `${name} is signed in. Your Inhouse agent reads nothing until an admin has checked what each tool does.` }
  }
  if (s.first) {
    return who === 'admin'
      ? { title: `Finish connecting ${name}`, text: s.waits === 'key' ? 'It waits for its API key.' : 'It waits for a sign-in.' }
      : { title: 'An admin is setting this up', text: "It shows here as connected when it's ready. There's nothing for you to do." }
  }
  return null
}

/** A tool as a row on the page: what it does for the agent, by the confirmed mark and whether it's hidden. */
export type RowTag = 'On' | 'Asks first' | 'Off' | 'Hidden' | 'Not used' | 'Waiting for review'
/** Where a write tool's switch stands (decision 0033): Off, Ask each time (a card for every use) or On (runs, with Undo). */
export type SwitchMode = 'off' | 'ask' | 'write'
/**
 * `mode`: the switch an Admin can move on this row, or null for a row with none (a read, a tool waiting for review, a
 * hidden one, or any row while the connection can't be read). `destructive`: the hub classes it so (a reviewed manifest's word).
 */
export interface AbilityRow { name: string; title: string; text: string; icon: string; tag: RowTag; held: string | null; mode: SwitchMode | null; destructive: boolean }
/** The switch's three positions, in the order they read. */
export const SWITCH_OPTIONS: [SwitchMode, string][] = [['off', 'Off'], ['ask', 'Ask each time'], ['write', 'On']]
/** What the toast says once a tool's switch is saved. */
export function switchToast(tool: string, mode: SwitchMode): string {
  if (mode === 'write') return `${tool} is on. Your Inhouse agent uses it without asking, and each use waits 10 seconds so it can be undone.`
  if (mode === 'ask') return `${tool} asks each time. Every use waits for an approval.`
  return `${tool} is off. Your Inhouse agent won't use it.`
}

/** What a row's tag says while the connection can't be read: the tool is held, not off. */
const HELD: Record<'login' | 'key' | 'down', string> = { login: 'Waiting for a sign-in', key: 'Waiting for a new key', down: 'Unavailable now' }

/** The rows of "what your Inhouse agent can do", in the order a person reads them: reads, then writes that ask first, then what's held back. */
export function abilityRows(tools: readonly ConnectionTool[], state: State): AbilityRow[] {
  const lost = STATE[state].lost
  const held = lost !== null ? HELD[lost] : null
  const rows = tools.map((t): AbilityRow & { order: number } => {
    const text = t.description.trim() !== '' ? t.description : t.title ?? ''
    const title = t.title !== null && t.title.trim() !== '' ? t.title : t.name
    const base = { name: t.name, title, text, held, mode: null, destructive: t.class === 'destructive' }
    if (t.hidden === 'changed') return { ...base, icon: 'block', tag: 'Hidden', order: 3, text: 'Hidden since it changed. An admin checks it first.', held: null }
    if (t.hidden === 'gone') return { ...base, icon: 'block', tag: 'Not used', order: 4, text: "The tool isn't offered any more.", held: null }
    if (t.hidden === 'rejected') return { ...base, icon: 'block', tag: 'Not used', order: 4, text: "We can't use this tool as it's written.", held: null }
    if (t.mode === 'read') return { ...base, icon: 'visibility', tag: 'On', order: 0 }
    if (t.mode === 'new') return { ...base, icon: 'hourglass_empty', tag: 'Waiting for review', order: 2 }
    // A write tool, or one turned off: its switch moves only while the connection can be read (a held row has none).
    const mode = held === null ? t.mode : null
    if (t.mode === 'write') return { ...base, mode, icon: 'edit', tag: 'On', order: 1, text: text !== '' ? text : 'Runs without asking. Each use waits 10 seconds so it can be undone.' }
    if (t.mode === 'ask') return { ...base, mode, icon: 'edit', tag: 'Asks first', order: 1, text: text !== '' ? text : 'An admin approves each use.' }
    return { ...base, mode, icon: 'block', tag: 'Off', order: 4 }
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
 * The tool page's one approvals row, in words. An Admin lets members use the changes of any tools connected by address
 * (`t:mcp_member_approve`, a set); a Member reads where it stands. Either way each tool's switch still decides: On runs
 * the change, Ask each time shows its card.
 */
export function membersApproveWords(name: string, on: boolean, mayChange: boolean): { title: string; text: string } {
  if (mayChange) {
    // The mark covers every change in this tool, not one kind of change.
    if (on) return { title: 'Members can use changes', text: `A member's change in ${name} works as yours does: On runs it, Ask each time shows them its card.` }
    return { title: 'Members can use changes', text: `Off: an admin approves every change a member asks for in ${name}.` }
  }
  return on
    ? { title: 'You can use changes', text: `Your changes in ${name} work as an admin set each tool: On runs them, Ask each time shows you the card first.` }
    : { title: 'An admin approves changes', text: `Each change in ${name} waits for an admin's approval.` }
}

/**
 * Whether the agent may send what it read in other tools to this one (route 164). The egress guard refuses such a call
 * to a tool that isn't trusted and tells the person to mark it here, so both states are said, to an Admin and a Member alike.
 */
export function trustWords(name: string, trusted: boolean): { title: string; text: string } {
  return trusted
    ? { title: 'Trusted', text: `Your Inhouse agent may send what it reads in your other tools, such as a customer's email or an order number, to ${name}.` }
    : { title: 'Not trusted', text: `Your Inhouse agent won't send what it reads in your other tools to ${name}. It still uses what ${name} gives it.` }
}
