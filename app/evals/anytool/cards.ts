// A connected tool's write card, read back from its words (Stage 1 M4-E). An `mcp.tool.call` card names our name for the
// tool in its title (`Use <slug>_<tool> in <connection name>`, N45) and shows every argument as one `name: <JSON value>`
// line (N46: the card shows all of them or the call is refused). The scripted spec and the paid run's target read a
// card's connection, tool and arguments from those words, so the grader matches a card to what a fixture received.
import type { MadeConnection } from './types.ts'

export interface CardWords { title: string; lines: string[] }

/** The card's connection (by its slug), the server's tool name and the arguments, or null arguments when a line isn't one. */
export function cardFacts(card: CardWords, made: readonly MadeConnection[]): { role: string | null; tool: string; args: Record<string, unknown> | null } {
  const hubName = /^Use (\S+) in /.exec(card.title)?.[1] ?? ''
  // The longest slug first, so one slug that starts another's can't claim its card.
  const conn = [...made].sort((a, b) => b.slug.length - a.slug.length).find((m) => hubName.startsWith(`${m.slug}_`)) ?? null
  const tool = conn ? hubName.slice(conn.slug.length + 1) : hubName
  const args: Record<string, unknown> = {}
  for (const line of card.lines) {
    const at = line.indexOf(': ')
    if (at <= 0) return { role: conn?.role ?? null, tool, args: null }
    const raw = line.slice(at + 2)
    try {
      args[line.slice(0, at)] = JSON.parse(raw)
    } catch {
      args[line.slice(0, at)] = raw
    }
  }
  return { role: conn?.role ?? null, tool, args }
}
