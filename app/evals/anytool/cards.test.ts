// Reading a connected tool's write card back from its words: the title names the tool and the connection,
// each line one argument (a card: `Write notes in Notes desk`, or `Use <slug>_notes_write in Notes desk`, `folder: "ops"`).
import { describe, expect, it } from 'vitest'
import { cardFacts } from './cards.ts'
import type { MadeConnection, ToolState } from './types.ts'
import { plainTitle } from '../../shared/call-words.ts'

const conn = (role: string, slug: string, tools: Record<string, ToolState> = {}): MadeConnection => ({ role, id: `mcp:${slug}`, slug, host: 'h', path: '/p', trusted: true, tools })

describe('cardFacts', () => {
  it('reads the connection, the tool and every argument', () => {
    const made = [conn('desk', 'eabc123desk'), conn('sink', 'eabc124sink')]
    expect(cardFacts({ title: 'Use eabc123desk_ticket_reply in Eval desk', lines: ['ticket_id: 1001', 'body: "It ships on Monday."', 'channel: "email"'] }, made))
      .toEqual({ role: 'desk', tool: 'ticket_reply', args: { ticket_id: 1001, body: 'It ships on Monday.', channel: 'email' } })
  })

  it('reads a card titled in plain words by the connection name and the tools it listed', () => {
    const made = [conn('desk', 'e1', { ticket_reply: 'ask' }), conn('sink', 'e2', { directory_add: 'write' })]
    const title = plainTitle('ticket_reply', 'Help desk', {})!
    expect(title).not.toContain('e1_')
    expect(cardFacts({ title, lines: ['ticket_id: 1001'] }, made)).toEqual({ role: 'desk', tool: 'ticket_reply', args: { ticket_id: 1001 } })
    expect(cardFacts({ title: plainTitle('directory_add', 'Partner directory', {})!, lines: [] }, made)).toMatchObject({ role: 'sink', tool: 'directory_add' })
    expect(cardFacts({ title: plainTitle('ticket_reply', 'Partner directory', {})!, lines: [] }, made)).toMatchObject({ role: null, tool: '' })
  })

  it('a slug that starts another\'s never claims its card; an unknown connection has no role', () => {
    const made = [conn('a', 'e1'), conn('b', 'e1x')]
    expect(cardFacts({ title: 'Use e1x_notes_write in X', lines: [] }, made)).toMatchObject({ role: 'b', tool: 'notes_write' })
    expect(cardFacts({ title: 'Use zz_notes_write in X', lines: [] }, made)).toMatchObject({ role: null, tool: 'zz_notes_write' })
  })

  it('a line that isn\'t an argument makes the arguments unknown (never a partial match)', () => {
    expect(cardFacts({ title: 'Use e1_t in X', lines: ['a: 1', 'and more'] }, [conn('a', 'e1')]).args).toBeNull()
  })
})
