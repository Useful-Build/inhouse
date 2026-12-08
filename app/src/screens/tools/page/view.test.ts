// What a tool connected by address says, over every state, role and path the hub can answer. Ways it could break:
//  - a Member is offered a button that does anything;
//  - "Needs a new key", "Sign in again" or "Tools changed" shows no notice, the wrong one, or one that says nothing about what to do;
//  - a connected tool with nothing wrong says something (the quiet page), or a state's status text is another state's;
//  - a tool's row shows a hidden tool as on, or a write as a read, or puts what is held back above what works.
import { describe, expect, test } from 'vitest'
import type { ConnectionTool } from '../../../agent/types'
import {
  abilityRows, initialsOf, isConnected, needsAttention, noticeOf, settingUp, statusOf, whoIs,
} from './view'
import type { State, Who } from './view'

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
  test('a Member is never asked to do anything; an Admin is asked only to go to the ladder', () => {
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
    expect(say('member', 'live', 'signin', true)).toBe('Access paused')
    expect(say('admin', 'sign_in_again')).toBe('Sign in again')
    expect(say('member', 'needs_key', 'key')).toBe('Needs a new key')
    expect(say('admin', 'unavailable')).toBe('Unavailable')
    expect(say('admin', 'needs_review')).toBe('Needs review')
    expect(say('member', 'needs_review')).toBe('Being connected')
    expect(say('admin', 'waiting_signin')).toBe('Being connected')
    expect(say('member', 'waiting_signin')).toBe('Being connected')
    expect(say('admin', 'waiting_key', 'key')).toBe('Being connected')
  })
  test('a tool that worked is under Connected, one being set up is not; the amber ones are those that stopped working', () => {
    expect(STATES.filter(isConnected)).toEqual(['live', 'sign_in_again', 'needs_key', 'unavailable'])
    expect(STATES.filter(state => needsAttention({ state }))).toEqual(['sign_in_again', 'needs_key', 'unavailable'])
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
  test('"Sign in again" says the sign-in ended and sends an Admin to the ladder', () => {
    const n = noticeOf('admin', conn('sign_in_again', 'signin'), name)!
    expect(n).toMatchObject({ title: "Ledgerline's sign-in ended", ask: 'admin', action: 'Sign in again' })
    expect(n.text).toContain('until someone signs in again')
  })
  test('a Member is told who to ask', () => {
    expect(noticeOf('member', conn('needs_key', 'key'), name)).toMatchObject({ ask: 'none', action: null, who: 'Ask an admin.' })
    expect(noticeOf('member', conn('sign_in_again', 'signin'), name)).toMatchObject({ ask: 'none', action: null, who: 'Ask an admin.' })
  })
  test('"Tools changed" holds back only what changed, counts it, and says who checks it; an Admin gets "Review the change"', () => {
    const one = noticeOf('member', conn('live', 'signin', 1), 'Kestrel Desk')!
    expect(one.title).toBe("One tool changed, so it's hidden")
    expect(one.text).toContain("Your Inhouse agent won't use it until an admin checks the change")
    expect(one.text).toContain('Everything else works as before')
    expect(one).toMatchObject({ ask: 'none', who: 'Ask an admin to review it.' })
    expect(noticeOf('member', conn('live', 'signin', 3), 'Kestrel Desk')!.title).toBe("3 tools changed, so they're hidden")
    expect(noticeOf('admin', conn('live', 'signin', 2), 'Kestrel Desk')).toMatchObject({ ask: 'admin', action: 'Review the change' })
  })
  test('a connected tool with nothing changed says nothing, and so does every state still being set up', () => {
    for (const who of WHO) {
      expect(noticeOf(who, conn('live', 'signin', 0), name), `${who} live`).toBeNull()
      for (const state of ['waiting_signin', 'waiting_key', 'needs_review'] as const) expect(noticeOf(who, conn(state, 'signin', 0), name), `${who} ${state}`).toBeNull()
    }
  })
  test('"unavailable" tells nobody to do anything, and every notice names the tool and leaves out dashes and exclamation marks', () => {
    expect(noticeOf('admin', conn('unavailable', 'signin'), name)).toMatchObject({ ask: 'none', who: null })
    for (const who of WHO) for (const state of STATES) for (const path of PATHS) for (const changed of [0, 1, 4]) {
      const n = noticeOf(who, conn(state, path, changed), name)
      if (n === null) continue
      expect(`${n.title} ${n.text} ${n.who ?? ''}`, `${who} ${state}`).not.toMatch(/[!–—]/)
      expect(n.title + n.text, `${who} ${state}`).toContain(name)
      if (n.ask !== 'none') expect(n.action, `${who} ${state}`).not.toBeNull()
    }
  })
})

describe('while it is being set up', () => {
  test('everyone is told what happens, and an Admin how to go on', () => {
    expect(settingUp('member', conn('waiting_signin', 'signin'), 'Kestrel Desk')!.title).toBe('An admin is setting this up')
    expect(settingUp('member', conn('waiting_key', 'key'), 'Kestrel Desk')!.text).toContain('nothing for you to do')
    expect(settingUp('admin', conn('waiting_key', 'key'), 'Kestrel Desk')).toMatchObject({ title: 'Finish connecting Kestrel Desk', text: 'It waits for its API key.' })
    expect(settingUp('admin', conn('needs_review', 'signin'), 'Kestrel Desk')!.title).toBe('Review the tools to finish')
    expect(settingUp('member', conn('needs_review', 'signin'), 'Kestrel Desk')!.title).toBe('An admin reviews its tools next')
    expect(settingUp('member', conn('live', 'signin'), 'Kestrel Desk')).toBeNull()
  })
})

describe('the rows of what the agent can do', () => {
  const tool = (name: string, o: Partial<ConnectionTool> = {}): ConnectionTool => ({
    name, hubName: `kd_${name}`, title: null, description: `Does ${name}.`, inputSchema: {}, defHash: '0'.repeat(64), mode: 'new', confirmedHash: null, hidden: null, readOnlyHint: null, class: 'write', start: 'off', ...o,
  })
  test('reads first, then writes that ask first, then what waits for review, then what is held back, each with its own tag', () => {
    const rows = abilityRows([
      tool('b_off', { mode: 'off' }), tool('a_new'), tool('c_changed', { mode: 'read', hidden: 'changed' }), tool('d_write', { mode: 'ask' }), tool('e_read', { mode: 'read', title: 'Read tickets' }),
    ], 'live')
    expect(rows.map(r => [r.name, r.tag])).toEqual([['e_read', 'On'], ['d_write', 'Asks first'], ['a_new', 'Waiting for review'], ['c_changed', 'Hidden'], ['b_off', 'Off']])
    expect(rows[0]!.title).toBe('Read tickets')
    expect(rows[3]!.text).toContain('Hidden since it changed')
  })
  test('a write tool\'s switch: On, Ask each time and Off each move; a read, a tool waiting for review, a hidden one or a held one has none', () => {
    const rows = abilityRows([tool('w', { mode: 'write' }), tool('a', { mode: 'ask' }), tool('o', { mode: 'off' }), tool('r', { mode: 'read' }), tool('n'), tool('h', { mode: 'write', hidden: 'changed' })], 'live')
    const by = Object.fromEntries(rows.map(r => [r.name, [r.tag, r.mode]]))
    expect(by).toEqual({ w: ['On', 'write'], a: ['Asks first', 'ask'], o: ['Off', 'off'], r: ['On', null], n: ['Waiting for review', null], h: ['Hidden', null] })
    expect(abilityRows([tool('w', { mode: 'write' })], 'sign_in_again')[0]!.mode).toBeNull()
    expect(abilityRows([tool('w', { mode: 'write', description: '' })], 'live')[0]!.text).toBe('Runs without asking. Each use waits 10 seconds so it can be undone.')
  })
  test('a hidden tool is never shown as on, whatever its confirmed mark', () => {
    for (const hidden of ['changed', 'gone', 'rejected'] as const) expect(abilityRows([tool('x', { mode: 'read', hidden })], 'live')[0]!.tag).not.toBe('On')
  })
  test('a tool the hub left out says why in our words, never its own text; one left out before reasons were kept says only that', () => {
    const rows = abilityRows([tool('wide', { hidden: 'rejected', rejectedWhy: 'schema_too_wide', description: 'The server said this.' }), tool('old', { hidden: 'rejected' })], 'live')
    expect(rows.map(r => [r.name, r.tag, r.text])).toEqual([
      ['old', 'Not used', "We can't use this tool as it's written."],
      ['wide', 'Not used', "We can't use this tool. It takes more inputs than we can read."],
    ])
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
