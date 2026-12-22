// A connected tool's write card, read back from its words. An `mcp.tool.call` card's title is the tool's name said in
// plain words with the connection's name (shared/call-words.ts), or `Use <slug>_<tool> in <connection name>` when
// the name can't be said, and it shows every argument as one `name: <JSON value>` line (the card shows all of them or the
// call is refused). The scripted spec and the paid run's target read a card's connection, tool and arguments from those
// words, so the grader matches a card to what a fixture received.
import { plainTitle } from '../../shared/call-words.ts'
import { connectionName } from '../targets/connection-door.ts'
import type { MadeConnection } from './types.ts'

export interface CardWords { title: string; lines: string[] }

/** The lines as arguments, or null when one isn't an argument. */
function argsOf(lines: readonly string[]): Record<string, unknown> | null {
  const args: Record<string, unknown> = {}
  for (const line of lines) {
    const at = line.indexOf(': ')
    if (at <= 0) return null
    const raw = line.slice(at + 2)
    try {
      args[line.slice(0, at)] = JSON.parse(raw)
    } catch {
      args[line.slice(0, at)] = raw
    }
  }
  return args
}

/** The card's connection, the server's tool name and the arguments, or null arguments when a line isn't one. */
export function cardFacts(card: CardWords, made: readonly MadeConnection[]): { role: string | null; tool: string; args: Record<string, unknown> | null } {
  const args = argsOf(card.lines)
  for (const m of made) {
    const tool = Object.keys(m.tools).find((t) => plainTitle(t, connectionName(m.role), args ?? {}) === card.title)
    if (tool !== undefined) return { role: m.role, tool, args }
  }
  const hubName = /^Use (\S+) in /.exec(card.title)?.[1] ?? ''
  // The longest slug first, so one slug that starts another's can't claim its card.
  const conn = [...made].sort((a, b) => b.slug.length - a.slug.length).find((m) => hubName.startsWith(`${m.slug}_`)) ?? null
  return { role: conn?.role ?? null, tool: conn ? hubName.slice(conn.slug.length + 1) : hubName, args }
}
