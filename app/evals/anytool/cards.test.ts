// Reading a connected tool's write card back from its words (Stage 1 M4-E): the title names the connection and the tool,
// each line one argument (M4-W2's card: `Use <slug>_notes_write in Notes desk`, `folder: "ops"`).
import { describe, expect, it } from 'vitest'
import { cardFacts } from './cards.ts'
import type { MadeConnection } from './types.ts'

const conn = (role: string, slug: string): MadeConnection => ({ role, id: `mcp:${slug}`, slug, host: 'h', path: '/p', trusted: true, tools: {} })

describe('cardFacts', () => {
  it('reads the connection, the tool and every argument', () => {
    const made = [conn('desk', 'eabc123desk'), conn('sink', 'eabc124sink')]
    expect(cardFacts({ title: 'Use eabc123desk_ticket_reply in Eval desk', lines: ['ticket_id: 1001', 'body: "It ships on Monday."', 'channel: "email"'] }, made))
      .toEqual({ role: 'desk', tool: 'ticket_reply', args: { ticket_id: 1001, body: 'It ships on Monday.', channel: 'email' } })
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
