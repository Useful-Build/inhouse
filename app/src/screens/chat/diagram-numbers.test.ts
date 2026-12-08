// Ways this can fail, written first: two figures in one chat both named "Diagram 1" (the count restarting in each text part);
// a fence inside a code sample or an unrelated language fence taking a number; a count that moves while a part streams.
import { describe, expect, test } from 'vitest'
import type { ChatMessage } from '../../agent/types'
import { countDiagrams } from './markdown/policy'
import { diagramsBefore } from './diagram-numbers'

const FIG = '```mermaid\nflowchart LR\n  A --> B\n```'
const text = (id: string, t: string): ChatMessage => ({ id, role: 'agent', trace: 't', part: { type: 'text', text: t } })
const user = (id: string): ChatMessage => ({ id, role: 'user', text: id })

describe('countDiagrams', () => {
  test('counts mermaid fences only', () => {
    expect(countDiagrams(`Intro\n\n${FIG}\n\nThen\n\n~~~mermaid\nflowchart LR\n~~~\n\n\`\`\`ts\nconst a = 1\n\`\`\``)).toBe(2)
    expect(countDiagrams('no fences here')).toBe(0)
  })
  test('a fence shown inside a longer fence is code, not a diagram', () => {
    expect(countDiagrams('````md\n```mermaid\nflowchart LR\n```\n````')).toBe(0)
  })
  test('a diagram still being written counts, so a part is numbered the same while it streams', () => {
    expect(countDiagrams('```mermaid\nflowchart LR\n  A --> B')).toBe(1)
  })
})

describe('diagramsBefore', () => {
  test('numbers go on across text parts and turns', () => {
    const msgs = [user('q1'), text('a1', `One:\n${FIG}`), text('a2', `Two:\n${FIG}\n${FIG}`), user('q2'), text('a3', FIG)]
    expect(Object.fromEntries(diagramsBefore(msgs))).toEqual({ a1: 0, a2: 1, a3: 3 })
  })
  test('parts that are not text hold no diagram and need no number', () => {
    const table: ChatMessage = { id: 'a2', role: 'agent', trace: 't', part: { type: 'error', text: FIG, retryQuestion: '' } }
    expect(Object.fromEntries(diagramsBefore([text('a1', FIG), table, text('a3', 'x')]))).toEqual({ a1: 0, a3: 1 })
  })
})
