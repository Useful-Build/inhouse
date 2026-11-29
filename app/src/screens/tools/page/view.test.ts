// What a tool connected by address says (Stage 1 M4-U2a), over every state, role and path the hub can answer. Ways it could break:
//  - a Member, or an Admin on a connection not prepared for them, is offered a credential step or a button that does anything;
//  - the Admin's step shows on a connection that waits for the other kind of credential, or none (the hub would refuse it);
//  - "Needs a new key", "Sign in again" or "Tools changed" shows no notice, the wrong one, or one that says nothing about what to do;
//  - a connected tool with nothing wrong says something (the quiet page), or a state's status text is another state's;
//  - a tool's row shows a hidden tool as on, or a write as a read, or puts what is held back above what works.
import { describe, expect, test } from 'vitest'
import type { ConnectionTool } from '../../../agent/types'
import {
  abilityRows, adminSteps, initialsOf, isConnected, needsAttention, noticeOf, settingUp, statusOf, waitingFor, whoIs,
} from './view'
import type { State, Who } from './view'

const STATES: State[] = ['waiting_signin', 'waiting_key', 'needs_review', 'live', 'sign_in_again', 'needs_key', 'unavailable']
const PATHS = ['none', 'signin', 'key'] as const
const WHO: Who[] = ['team', 'admin', 'member']
const conn = (state: State, path: (typeof PATHS)[number], adminMaySignIn: boolean, changed = 0) => ({ state, path, adminMaySignIn, changed })

describe('who is looking', () => {
  test('from what the server says they may do (a known role other than the Inhouse team\'s never makes a person the team); nothing known is a Member', () => {
    expect(whoIs({ editTechnical: true, editBrandSettings: true })).toBe('team')
    expect(whoIs({ editTechnical: false, editBrandSettings: true })).toBe('admin')
    expect(whoIs({ editTechnical: false, editBrandSettings: false })).toBe('member')
    expect(whoIs(null)).toBe('member')
    expect(whoIs(undefined)).toBe('member')
    // The demo's sample Admin may do everything, the technical right too, and is still an Admin (Stage 1 M4-U2b, D3).
    expect(whoIs({ editTechnical: true, editBrandSettings: true }, 'admin')).toBe('admin')
    expect(whoIs({ editTechnical: true, editBrandSettings: true }, 'inhouse')).toBe('team')
    expect(whoIs({ editTechnical: false, editBrandSettings: true }, 'inhouse')).toBe('admin')
    expect(whoIs({ editTechnical: true, editBrandSettings: false }, 'member')).toBe('member')
  })
})

describe('the Admin\'s step', () => {
  test('exactly when an Admin is looking at a connection prepared for them that waits for the credential its path takes', () => {
    const rows: string[] = []
    for (const who of WHO) for (const state of STATES) for (const path of PATHS) for (const may of [true, false]) {
      const c = conn(state, path, may)
      const yes = adminSteps(who, c)
      const wants = (path === 'signin' && (state === 'waiting_signin' || state === 'sign_in_again')) || (path === 'key' && (state === 'waiting_key' || state === 'needs_key'))
      expect(yes, `${who} ${state} ${path} ${may}`).toBe(who === 'admin' && may && wants)
      if (yes) rows.push(`${state} ${path}`)
    }
    expect(new Set(rows)).toEqual(new Set(['waiting_signin signin', 'sign_in_again signin', 'waiting_key key', 'needs_key key']))
  })
  test('a Member and the Inhouse team are never given the Admin\'s credential step, and a Member is never asked to do anything', () => {
    for (const state of STATES) for (const path of PATHS) for (const may of [true, false]) {
      for (const who of ['member', 'team'] as const) expect(adminSteps(who, conn(state, path, may)), `${who} ${state} ${path}`).toBe(false)
      expect(noticeOf('member', conn(state, path, may, 1), 'Kestrel Desk')?.ask ?? 'none', `member ${state}`).toBe('none')
      expect(noticeOf('admin', conn(state, path, false, 1), 'Kestrel Desk')?.ask ?? 'none', `admin not prepared ${state}`).not.toBe('credential')
    }
  })
  test('waitingFor reads the path: a sign-in never waits for a key, and a path with no login waits for nothing', () => {
    expect(waitingFor({ state: 'waiting_signin', path: 'key' })).toBeNull()
    expect(waitingFor({ state: 'needs_key', path: 'signin' })).toBeNull()
    for (const state of STATES) expect(waitingFor({ state, path: 'none' }), state).toBeNull()
    expect(waitingFor({ state: 'sign_in_again', path: 'signin' })).toBe('signin')
    expect(waitingFor({ state: 'needs_key', path: 'key' })).toBe('key')
  })
})

describe('the status by the name', () => {
  test('each state says its own words, by who is looking', () => {
    const say = (who: Who, state: State, path: (typeof PATHS)[number] = 'signin', may = true, paused = false) => statusOf(who, conn(state, path, may), paused)
    expect(say('member', 'live')).toBe('Connected')
    expect(say('member', 'live', 'signin', true, true)).toBe('Access paused')
    expect(say('admin', 'sign_in_again')).toBe('Sign in again')
    expect(say('member', 'needs_key', 'key')).toBe('Needs a new key')
    expect(say('team', 'unavailable')).toBe('Unavailable')
    expect(say('team', 'needs_review')).toBe('Needs review')
    expect(say('admin', 'needs_review')).toBe('Being connected')
    expect(say('admin', 'waiting_signin')).toBe('Waiting for you')
    expect(say('admin', 'waiting_key', 'key')).toBe('Waiting for you')
    expect(say('admin', 'waiting_signin', 'signin', false), 'an Admin it was not prepared for').toBe('Being connected')
    expect(say('member', 'waiting_signin')).toBe('Being connected')
    expect(say('team', 'waiting_key', 'key')).toBe('Being connected')
  })
  test('a tool that worked is under Connected, one being set up is not; the amber ones are those that need someone', () => {
    expect(STATES.filter(isConnected)).toEqual(['live', 'sign_in_again', 'needs_key', 'unavailable'])
    expect(needsAttention('member', conn('live', 'signin', false))).toBe(false)
    expect(needsAttention('member', conn('sign_in_again', 'signin', false))).toBe(true)
    expect(needsAttention('admin', conn('waiting_signin', 'signin', true))).toBe(true)
    expect(needsAttention('member', conn('waiting_signin', 'signin', true))).toBe(false)
  })
})

describe('the one notice', () => {
  const name = 'Ledgerline'
  test('"Needs a new key" says what stopped, what it means and what to do, and the Admin it was prepared for gets the button', () => {
    const n = noticeOf('admin', conn('needs_key', 'key', true), name)!
    expect(n).toMatchObject({ title: 'Ledgerline stopped accepting the saved key', ask: 'credential', action: 'Add a new key', who: null })
    expect(n.text).toContain("can't read Ledgerline")
    expect(n.text).toContain("Add one from Ledgerline's settings")
  })
  test('"Sign in again" says the sign-in ended and offers the Admin the sign-in', () => {
    const n = noticeOf('admin', conn('sign_in_again', 'signin', true), name)!
    expect(n).toMatchObject({ title: "Ledgerline's sign-in ended", ask: 'credential', action: 'Sign in again' })
    expect(n.text).toContain('until someone signs in again')
  })
  test('a Member is told who to ask, and an Admin it was not prepared for is told to ask the Inhouse team', () => {
    expect(noticeOf('member', conn('needs_key', 'key', true), name)).toMatchObject({ ask: 'none', action: null, who: 'Ask an admin.' })
    expect(noticeOf('member', conn('needs_key', 'key', false), name)).toMatchObject({ ask: 'none', who: 'Ask your Inhouse team.' })
    expect(noticeOf('admin', conn('sign_in_again', 'signin', false), name)).toMatchObject({ ask: 'none', who: 'Ask your Inhouse team.' })
  })
  test('the Inhouse team is sent to its own ladder, with the same words on the button', () => {
    expect(noticeOf('team', conn('sign_in_again', 'signin', false), name)).toMatchObject({ ask: 'team', action: 'Sign in again' })
    expect(noticeOf('team', conn('needs_key', 'key', false), name)).toMatchObject({ ask: 'team', action: 'Add a new key' })
  })
  test('"Tools changed" holds back only what changed, counts it, and says who checks it; the team gets "Review the change"', () => {
    const one = noticeOf('admin', conn('live', 'signin', true, 1), 'Kestrel Desk')!
    expect(one.title).toBe("One tool changed, so it's hidden")
    expect(one.text).toContain("Your agent won't use it until your Inhouse team checks the change")
    expect(one.text).toContain('Everything else works as before')
    expect(one).toMatchObject({ ask: 'none', who: 'Ask your Inhouse team to review it.' })
    expect(noticeOf('member', conn('live', 'signin', true, 3), 'Kestrel Desk')!.title).toBe("3 tools changed, so they're hidden")
    expect(noticeOf('team', conn('live', 'signin', true, 2), 'Kestrel Desk')).toMatchObject({ ask: 'team', action: 'Review the change' })
  })
  test('a connected tool with nothing changed says nothing, and so does every state still being set up', () => {
    for (const who of WHO) {
      expect(noticeOf(who, conn('live', 'signin', true, 0), name), `${who} live`).toBeNull()
      for (const state of ['waiting_signin', 'waiting_key', 'needs_review'] as const) expect(noticeOf(who, conn(state, 'signin', true, 0), name), `${who} ${state}`).toBeNull()
    }
  })
  test('"unavailable" tells nobody to do anything, and every notice names the tool and leaves out dashes and exclamation marks', () => {
    expect(noticeOf('admin', conn('unavailable', 'signin', true), name)).toMatchObject({ ask: 'none', who: null })
    for (const who of WHO) for (const state of STATES) for (const path of PATHS) for (const changed of [0, 1, 4]) {
      const n = noticeOf(who, conn(state, path, true, changed), name)
      if (n === null) continue
      expect(`${n.title} ${n.text} ${n.who ?? ''}`, `${who} ${state}`).not.toMatch(/[!–—]/)
      expect(n.title + n.text, `${who} ${state}`).toContain(name)
      if (n.ask !== 'none') expect(n.action, `${who} ${state}`).not.toBeNull()
    }
  })
})

describe('while it is being set up', () => {
  test('an Admin it was prepared for gets the step, not a line; everyone else is told what happens, and the team how to go on', () => {
    expect(settingUp('admin', conn('waiting_signin', 'signin', true), 'Kestrel Desk')).toBeNull()
    expect(settingUp('admin', conn('waiting_signin', 'signin', false), 'Kestrel Desk')!.title).toBe('Your Inhouse team is setting this up')
    expect(settingUp('member', conn('waiting_key', 'key', true), 'Kestrel Desk')!.text).toContain('nothing for you to do')
    expect(settingUp('team', conn('waiting_key', 'key', false), 'Kestrel Desk')).toMatchObject({ title: 'Finish connecting Kestrel Desk', text: 'It waits for its API key.' })
    expect(settingUp('team', conn('needs_review', 'signin', false), 'Kestrel Desk')!.title).toBe('Review the tools to finish')
    expect(settingUp('admin', conn('needs_review', 'signin', true), 'Kestrel Desk')!.title).toBe('Your Inhouse team reviews its tools next')
    expect(settingUp('member', conn('live', 'signin', true), 'Kestrel Desk')).toBeNull()
  })
})

describe('the rows of what the agent can do', () => {
  const tool = (name: string, o: Partial<ConnectionTool> = {}): ConnectionTool => ({
    name, hubName: `kd_${name}`, title: null, description: `Does ${name}.`, inputSchema: {}, defHash: '0'.repeat(64), mode: 'new', confirmedHash: null, hidden: null, readOnlyHint: null, ...o,
  })
  test('reads first, then writes that ask first, then what waits for review, then what is held back, each with its own tag', () => {
    const rows = abilityRows([
      tool('b_off', { mode: 'off' }), tool('a_new'), tool('c_changed', { mode: 'read', hidden: 'changed' }), tool('d_write', { mode: 'write' }), tool('e_read', { mode: 'read', title: 'Read tickets' }),
    ], 'live')
    expect(rows.map(r => [r.name, r.tag])).toEqual([['e_read', 'On'], ['d_write', 'Asks first'], ['a_new', 'Waiting for review'], ['c_changed', 'Hidden'], ['b_off', 'Off']])
    expect(rows[0]!.title).toBe('Read tickets')
    expect(rows[3]!.text).toContain('Hidden since it changed')
  })
  test('a hidden tool is never shown as on, whatever its confirmed mark', () => {
    for (const hidden of ['changed', 'gone', 'rejected'] as const) expect(abilityRows([tool('x', { mode: 'read', hidden })], 'live')[0]!.tag).not.toBe('On')
  })
  test('while the connection can not be read the tools are held, not off: each row says what it waits for', () => {
    const held = (state: State) => abilityRows([tool('x', { mode: 'read' })], state)[0]!.held
    expect(held('sign_in_again')).toBe('Waiting for a sign-in')
    expect(held('needs_key')).toBe('Waiting for a new key')
    expect(held('unavailable')).toBe('Unavailable now')
    expect(held('live')).toBeNull()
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
