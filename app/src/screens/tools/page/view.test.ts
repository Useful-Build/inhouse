// What a tool connected by address says, over every state, role and path the hub can answer. Ways it could break:
//  - a Member is offered a button that does anything;
//  - "Needs a new key", "Sign in again" or "Tools changed" shows no notice, the wrong one, or one that says nothing about what to do;
//  - a connected tool with nothing wrong says something (the quiet page), or a state's status text is another state's;
//  - a check counts a tool that didn't change, misses one added, gone or redefined, or says so in the wrong words.
// (Each tool's row and level are levels.test.ts.)
import { describe, expect, test } from 'vitest'
import {
  appRowOf, checkedWords, failedWhy, isConnected, needsAttention, noticeOf, pausedNotice, removedText, removeWords, settingUp, statusOf, toolsChanged, whenOf, whoIs,
} from './view'
import type { State, Who } from './view'
import { initialsOf } from './initials'

const STATES: State[] = ['waiting_signin', 'waiting_key', 'needs_review', 'live', 'sign_in_again', 'needs_key', 'unavailable']
const PATHS = ['none', 'signin', 'key'] as const
const WHO: Who[] = ['admin', 'member']
const conn = (state: State, path: (typeof PATHS)[number], changed = 0) => ({ state, path, changed })

describe('who is looking', () => {
  test('from what the server says they may do, never a role\'s name: the technical right makes an Admin; nothing known is a Member', () => {
    expect(whoIs({ editTechnical: true })).toBe('admin')
    expect(whoIs({ editTechnical: false })).toBe('member')
    expect(whoIs(null)).toBe('member')
    expect(whoIs(undefined)).toBe('member')
  })
  test('a Member is never asked to do anything; an Admin is asked only to go to the connect dialog', () => {
    for (const state of STATES) for (const path of PATHS) for (const changed of [0, 1]) {
      expect(noticeOf('member', conn(state, path, changed), 'Kestrel Desk')?.ask ?? 'none', `member ${state}`).toBe('none')
      expect(['admin', 'none'], `admin ${state}`).toContain(noticeOf('admin', conn(state, path, changed), 'Kestrel Desk')?.ask ?? 'none')
    }
  })
})

describe('the status by the name', () => {
  test('each state says its own words, by who is looking', () => {
    const say = (who: Who, state: State, path: (typeof PATHS)[number] = 'signin', paused = false) => statusOf(who, conn(state, path), paused)
    expect(say('member', 'live')).toBe('Connected')
    expect(say('member', 'live', 'signin', true)).toBe('Paused')
    expect(say('admin', 'sign_in_again')).toBe('Sign-in ended')
    expect(say('member', 'needs_key', 'key')).toBe('Needs a new key')
    expect(say('admin', 'unavailable')).toBe('Unavailable')
    expect(say('admin', 'needs_review')).toBe('Needs review')
    expect(say('member', 'needs_review')).toBe('Being connected')
    expect(say('admin', 'waiting_signin')).toBe('Being connected')
    expect(say('member', 'waiting_signin')).toBe('Being connected')
    expect(say('admin', 'waiting_key', 'key')).toBe('Being connected')
  })
  test('a paused tool tells only an Admin to resume it; a Member is told who can', () => {
    const text = 'Inhouse stopped reading Kestrel Desk. Checks and skills that use it leave it out.'
    expect(pausedNotice('admin', 'Kestrel Desk')).toEqual({ icon: 'pause_circle', title: 'Access is paused', text, ask: 'resume', action: 'Resume access', who: null })
    expect(pausedNotice('member', 'Kestrel Desk', ['Sam'])).toEqual({ icon: 'pause_circle', title: 'Access is paused', text, ask: 'none', action: null, who: 'Ask Sam.' })
  })
  test('a tool that worked is under Connected, one being set up is not; the amber ones are those that stopped working', () => {
    expect(STATES.filter(isConnected)).toEqual(['live', 'sign_in_again', 'needs_key', 'unavailable'])
    expect(STATES.filter(state => needsAttention({ state }))).toEqual(['sign_in_again', 'needs_key', 'unavailable'])
  })
  test('a connected tool whose tools are left out, or with an action that changed, "Needs a look"; a lost login or key still says its own words, and a tool being set up never says it', () => {
    for (const state of STATES) for (const who of WHO) for (const paused of [false, true]) {
      const c = { ...conn(state, 'signin'), leftOut: true as const }
      const plain = statusOf(who, conn(state, 'signin'), paused)
      const words = state === 'live' && !paused ? 'Needs a look' : plain
      expect(statusOf(who, c, paused), `${who} ${state}`).toBe(words)
      expect(statusOf(who, conn(state, 'signin', 1), paused), `${who} ${state} changed`).toBe(words)
      expect(needsAttention(c), state).toBe(state !== 'live' ? needsAttention({ state }) : true)
    }
  })
})

describe('the one notice', () => {
  const name = 'Ledgerline'
  test('"Needs a new key" says what stopped, what it means and what to do, and an Admin gets the button', () => {
    const n = noticeOf('admin', conn('needs_key', 'key'), name)!
    expect(n).toMatchObject({ title: 'Ledgerline stopped accepting the saved key', ask: 'admin', action: 'Add a new key', who: null })
    expect(n.text).toContain("can't read Ledgerline")
    expect(n.text).toContain("Add one from Ledgerline's settings")
  })
  test('"Sign in again" says the sign-in ended and sends an Admin to the connect dialog', () => {
    const n = noticeOf('admin', conn('sign_in_again', 'signin'), name)!
    expect(n).toMatchObject({ title: "Ledgerline's sign-in ended", ask: 'admin', action: 'Sign in again' })
    expect(n.text).toContain('until someone signs in again')
  })
  test('a Member is told who to ask', () => {
    expect(noticeOf('member', conn('needs_key', 'key'), name)).toMatchObject({ ask: 'none', action: null, who: 'Ask an admin.' })
    expect(noticeOf('member', conn('sign_in_again', 'signin'), name)).toMatchObject({ ask: 'none', action: null, who: 'Ask an admin.' })
    expect(noticeOf('member', conn('needs_key', 'key'), name, ['Sam'])).toMatchObject({ ask: 'none', action: null, who: 'Ask Sam.' })
    expect(noticeOf('member', conn('sign_in_again', 'signin'), name, ['Sam', 'Dana'])).toMatchObject({ ask: 'none', action: null, who: 'Ask Sam or Dana.' })
  })
  test('a changed action is held back on its own: the notice names it or counts them, says who looks, and an Admin gets "See what changed"', () => {
    const one = noticeOf('member', conn('live', 'signin', 1), 'Kestrel Desk')!
    expect(one.title).toBe("One of Kestrel Desk's actions changed")
    expect(one.text).toBe("Inhouse won't use it until an admin has looked. Everything else works as before.")
    expect(one).toMatchObject({ ask: 'none', who: 'Ask an admin.' })
    expect(noticeOf('member', conn('live', 'signin', 1), 'Kestrel Desk', [], { changedTitle: 'Update ticket' })!.title).toBe('"Update ticket" changed')
    expect(noticeOf('member', conn('live', 'signin', 1), 'Kestrel Desk', ['Sam', 'Dana', 'Priya'])).toMatchObject({ who: 'Ask Sam, Dana or Priya.' })
    const more = noticeOf('member', conn('live', 'signin', 3), 'Kestrel Desk')!
    expect(more.title).toBe("3 of Kestrel Desk's actions changed")
    expect(more.text).toContain("won't use them until")
    expect(noticeOf('admin', conn('live', 'signin', 2), 'Kestrel Desk')).toMatchObject({ ask: 'admin', action: 'See what changed' })
  })
  test('one at a time: a pause speaks over everything else that is wrong with a tool that has worked, so Resume is there and the status agrees', () => {
    for (const state of STATES) for (const who of WHO) {
      const c = { ...conn(state, 'signin', 2), leftOut: true as const }
      const n = noticeOf(who, c, name, ['Sam'], { paused: true })
      if (!isConnected(state)) { expect(n, `${who} ${state}`).toBeNull(); continue }
      expect(n, `${who} ${state}`).toEqual(pausedNotice(who, name, ['Sam']))
      expect(statusOf(who, c, true), `${who} ${state}`).toBe('Paused')
      // Resumed, it says what else is wrong.
      expect(noticeOf(who, c, name, ['Sam'])!.title, `${who} ${state}`).not.toBe(n!.title)
    }
  })
  test('a connected tool with nothing changed says nothing, and so does every state still being set up', () => {
    for (const who of WHO) {
      expect(noticeOf(who, conn('live', 'signin', 0), name), `${who} live`).toBeNull()
      for (const state of ['waiting_signin', 'waiting_key', 'needs_review'] as const) expect(noticeOf(who, conn(state, 'signin', 0), name), `${who} ${state}`).toBeNull()
    }
  })
  test('"unavailable" tells nobody to do anything, and every notice names the tool and leaves out dashes and exclamation marks', () => {
    expect(noticeOf('admin', conn('unavailable', 'signin'), name)).toMatchObject({ ask: 'none', who: null })
    for (const who of WHO) for (const state of STATES) for (const path of PATHS) for (const changed of [0, 1, 4]) for (const leftOut of [undefined, true] as const) {
      const n = noticeOf(who, { ...conn(state, path, changed), ...(leftOut ? { leftOut } : {}) }, name)
      if (n === null) continue
      expect(`${n.title} ${n.text} ${n.who ?? ''}`, `${who} ${state}`).not.toMatch(/[!–—]/)
      expect(n.title + n.text, `${who} ${state}`).toContain(name)
      if (n.ask !== 'none') expect(n.action, `${who} ${state}`).not.toBeNull()
    }
  })
  test('tools left out of the agent\'s list: the notice says so and what to do; an Admin chooses tools in Permissions, a Member asks an admin; it speaks over a change, not over a lost login', () => {
    const title = "Inhouse isn't using Ledgerline yet"
    const text = "It offers more actions than Inhouse can check at once. Block the ones you don't need and it can use the rest."
    const left = (state: State, changed = 0) => ({ ...conn(state, 'signin', changed), leftOut: true as const })
    expect(noticeOf('admin', left('live', 2), name)).toEqual({ icon: 'tune', title, text, ask: 'permissions', action: 'Choose actions', who: null })
    expect(noticeOf('member', left('live'), name)).toEqual({ icon: 'tune', title, text, ask: 'none', action: null, who: 'Ask an admin.' })
    expect(noticeOf('member', left('live'), name, ['Sam'])).toMatchObject({ who: 'Ask Sam.' })
    expect(noticeOf('admin', left('sign_in_again'), name)?.title).toBe("Ledgerline's sign-in ended")
    for (const state of ['waiting_signin', 'waiting_key', 'needs_review'] as const) expect(noticeOf('admin', left(state), name), state).toBeNull()
  })
})

describe('while it is being set up', () => {
  test('everyone is told what happens, and an Admin how to go on', () => {
    expect(settingUp('member', conn('waiting_signin', 'signin'), 'Kestrel Desk', true)!.title).toBe('An admin is setting this up')
    expect(settingUp('member', conn('waiting_key', 'key'), 'Kestrel Desk', true)!.text).toContain('nothing for you to do')
    expect(settingUp('admin', conn('waiting_key', 'key'), 'Kestrel Desk', true)).toMatchObject({ title: 'Finish connecting Kestrel Desk', text: 'It waits for its API key.' })
    expect(settingUp('admin', conn('needs_review', 'signin'), 'Kestrel Desk', true)).toMatchObject({ title: 'Kestrel Desk is signed in', text: 'Inhouse reads nothing until you finish connecting. Its reads are then allowed, and its changes ask first.', action: 'Finish connecting' })
    // A re-review (a tool confirmed before) or a list not read yet: what finishing sets isn't the defaults, so no promise.
    expect(settingUp('admin', conn('needs_review', 'signin'), 'Kestrel Desk', false)).toMatchObject({ title: 'Kestrel Desk is signed in', text: 'Inhouse reads nothing until you finish connecting.' })
    expect(settingUp('member', conn('needs_review', 'signin'), 'Kestrel Desk', true)!.title).toBe('An admin finishes connecting it next')
    // A connect left before its sign-in goes straight to the sign-in.
    expect(settingUp('admin', conn('waiting_signin', 'signin'), 'Kestrel Desk', true)).toMatchObject({ title: "The sign-in isn't finished", text: 'Sign in to Kestrel Desk and Inhouse can start reading it.', ask: 'signin', action: 'Continue' })
    expect(settingUp('member', conn('live', 'signin'), 'Kestrel Desk', true)).toBeNull()
  })
})

describe('a try the hub recorded as failed', () => {
  const failed = (state: State, lastError: 'unreachable' | 'signin_refused' | 'other') => ({ ...conn(state, 'signin'), lastError })
  test('says why in the connect list\'s own sentence, or plainly when no reason fits; nothing when none is recorded', () => {
    expect(failedWhy({ lastError: 'unreachable' })).toBe("We couldn't reach the tool.")
    expect(failedWhy({ lastError: 'other' })).toBe('The last try stopped before it finished.')
    expect(failedWhy({})).toBeNull()
  })
  test('a connect that never worked reads "Didn\'t connect" with its reason, not "Being connected"', () => {
    expect(statusOf('admin', failed('waiting_signin', 'unreachable'), false)).toBe("Didn't connect")
    expect(statusOf('member', failed('waiting_signin', 'unreachable'), false)).toBe("Didn't connect")
    expect(statusOf('admin', conn('waiting_signin', 'signin'), false)).toBe('Being connected')
    expect(settingUp('admin', failed('waiting_signin', 'unreachable'), 'Kestrel Desk', true)).toMatchObject({ title: "Kestrel Desk isn't connected yet", text: "We couldn't reach the tool. Inhouse can't read it until it connects.", ask: 'admin', action: 'Try again' })
    expect(statusOf('admin', failed('waiting_signin', 'signin_refused'), false)).toBe("Didn't connect")
    expect(settingUp('admin', failed('waiting_signin', 'signin_refused'), 'Kestrel Desk', true)!.text).toBe("The sign-in was refused, so Inhouse can't read it. Check that your account there is allowed to connect apps, then try again.")
    expect(settingUp('member', failed('waiting_key', 'other'), 'Kestrel Desk', true)).toMatchObject({ text: "The last try stopped before it finished. Inhouse can't read it until it connects.", ask: 'none', who: 'Ask an admin.' })
  })
  test('a review that waits stays a review, whatever the list said', () => {
    expect(statusOf('admin', failed('needs_review', 'unreachable'), false)).toBe('Needs review')
    expect(settingUp('admin', failed('needs_review', 'unreachable'), 'Kestrel Desk', true)!.title).toBe('Kestrel Desk is signed in')
  })
})

describe('the tile', () => {
  test('two letters: the first of two words, else the first two letters', () => {
    expect(initialsOf('Kestrel Desk')).toBe('KD')
    expect(initialsOf('ledgerline')).toBe('LE')
    expect(initialsOf('  ')).toBe('')
    expect(initialsOf('Help desk of Fernhill')).toBe('HD')
  })
})

describe('a check of the tools, and when it signed in', () => {
  const t = (name: string, defHash: string, hidden: 'gone' | 'changed' | null = null) => ({ name, defHash, hidden })
  test('counts each tool added, gone or redefined once, and nothing that stayed the same', () => {
    const before = [t('a', '1'), t('b', '1'), t('c', '1'), t('d', '1', 'gone')]
    expect(toolsChanged(before, before)).toBe(0)
    expect(toolsChanged(before, [t('a', '1'), t('b', '2'), t('e', '1'), t('d', '1', 'gone')])).toBe(3)
    // A tool that left the list counts once, as it goes; one held `changed` at the same text is no change.
    expect(toolsChanged(before, [t('a', '1'), t('b', '1'), t('c', '1', 'gone'), t('d', '1', 'gone')])).toBe(1)
    expect(toolsChanged(before, [t('a', '1', 'changed'), t('b', '1'), t('c', '1')])).toBe(0)
  })
  test('says what came of it', () => {
    expect(checkedWords(0)).toBe('Just now. No changes.')
    expect(checkedWords(4)).toBe('Just now. 4 changed.')
    // Nothing to compare with: it claims no more than the check.
    expect(checkedWords(null)).toBe('Just now')
    // The hub's own counts say which kind, each only when there is one.
    const by = { added: 2, addedAsk: 1, updated: 1, updatedAsk: 0, removed: 0 }
    expect(checkedWords(3, by)).toBe('Just now. 2 new, 1 updated.')
    expect(checkedWords(0, { ...by, added: 0, updated: 0 })).toBe('Just now. No changes.')
  })
  test('when it signed in, was checked and was last read: the day, then the time', () => {
    expect(whenOf('today', '9:41 AM')).toBe('Today, 9:41 AM')
    expect(whenOf('Dec 2', '9:41 AM')).toBe('Dec 2, 9:41 AM')
  })
})

describe('Remove', () => {
  test('the confirm says it signs out only where a login or key is held, then how routines, skills and waiting changes fare', () => {
    expect(removeWords('Klaviyo', true)).toEqual({
      text: 'Inhouse signs out of Klaviyo and deletes it here.',
      also: 'Changes waiting for approval are withdrawn, and routines and skills that use it run without it. You can connect it again any time.',
    })
    expect(removeWords('Notes', false).text).toBe('Inhouse deletes Notes here.')
  })
  test('the toast says when the tool kept its access, as Disconnect does', () => {
    expect(removedText('Klaviyo', true)).toBe('Klaviyo is removed.')
    expect(removedText('Klaviyo', false)).toBe("Klaviyo is removed, but its access wasn't removed on its side. Remove the app there too.")
  })
})

describe('the App row of a sign-in', () => {
  const NO_REG = { mcp: 'https://mcp.kestreldesk.com/mcp', metadata: [], issuer: null, authorize: 'https://auth.kestreldesk.com/authorize', token: 'https://auth.kestreldesk.com/token', registration: null, revoke: null }
  const sign = (o: Partial<Parameters<typeof appRowOf>[0]> = {}): Parameters<typeof appRowOf>[0] => ({ transport: 'https', path: 'signin', destinations: NO_REG, ...o })
  test('an ID the hub holds is shown, signed in or not', () => {
    expect(appRowOf(sign({ clientId: 'Iv23' }), false)).toEqual({ clientId: 'Iv23' })
    expect(appRowOf(sign({ clientId: 'Iv23' }), true)).toEqual({ clientId: 'Iv23' })
  })
  test('a login server with no registration that signed in with no ID held has an app whose ID is not known', () => {
    expect(appRowOf(sign(), true)).toBe('unshown')
  })
  test('the recorded client source decides where no ID is held: only a hand-registered app has a row', () => {
    for (const clientSource of ['cimd', 'registered', 'saved'] as const) expect(appRowOf(sign({ clientSource }), true)).toBeNull()
    expect(appRowOf(sign({ clientSource: 'app' }), true)).toBe('unshown')
    // A server that takes registrations and refused ours still signs in with the team's own app.
    expect(appRowOf(sign({ clientSource: 'app', destinations: { ...NO_REG, registration: 'https://auth.kestreldesk.com/register' } }), true)).toBe('unshown')
  })
  test('no row: not signed in yet, a server that registers us, one our ID page signs in at alone, a key or no sign-in', () => {
    expect(appRowOf(sign(), false)).toBeNull()
    expect(appRowOf(sign({ destinations: { ...NO_REG, registration: 'https://auth.kestreldesk.com/register' } }), true)).toBeNull()
    expect(appRowOf(sign({ destinations: { ...NO_REG, mcp: 'https://mcp.xero.com/mcp' } }), true)).toBeNull()
    expect(appRowOf(sign({ path: 'key' }), true)).toBeNull()
    expect(appRowOf(sign({ path: 'none' }), true)).toBeNull()
    expect(appRowOf(sign({ destinations: null }), true)).toBeNull()
  })
})
