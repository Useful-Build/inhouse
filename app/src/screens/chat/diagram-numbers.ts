// Diagrams are named "Diagram 1", "Diagram 2" down the whole chat, not from 1 again in each text part (an answer's notes and
// its card are separate texts, and so is every turn). A text part's first diagram takes the next number after the diagrams
// of the parts before it, counted from their words, so the number is the same on every render and while the part streams.
import { createContext } from 'react'
import type { ChatMessage } from '../../agent/types'
import { countDiagrams } from './markdown/policy'

/**
 * Each text part's id with how many diagrams the chat's earlier text parts hold. `live`: the keys of blocks still being
 * written, after every stored part: each counts the stored parts' diagrams, as its stored part will.
 */
export function diagramsBefore(msgs: readonly ChatMessage[], live: readonly string[] = []): Map<string, number> {
  const out = new Map<string, number>()
  let n = 0
  for (const m of msgs) {
    if (m.role !== 'agent' || m.part.type !== 'text') continue
    out.set(m.id, n)
    n += countDiagrams(m.part.text)
  }
  for (const key of live) out.set(key, n)
  return out
}

export const DiagramsBeforeContext = createContext<ReadonlyMap<string, number>>(new Map())
