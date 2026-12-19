// @vitest-environment jsdom
// The demo's diagram answers against the real Mermaid parser: the E2E specs rely on the plain one drawing and the rough one
// failing to parse (so its card shows "Couldn't draw this diagram." for a parse error, not for an address check).
import { describe, expect, it } from 'vitest'
import { BROKEN_DIAGRAM_ANSWER, DIAGRAM_ANSWER, DIAGRAM_SAMPLES, DIAGRAM_TYPES_ANSWER, FETCH_ATTACK_ANSWER, MERMAID_CHART_ANSWER } from './mock-script'
import { FETCH_ATTACK_SAMPLES, DRAWN_DIAGRAM_TYPES } from '../../shared/diagram-types'
import { MERMAID_CONFIG } from '../screens/chat/markdown/diagram-theme'
import { checkSource } from '../screens/chat/markdown/diagram-svg'

const fence = (answer: string) => /```mermaid\n([\s\S]*?)\n```/.exec(answer)![1]

describe("the demo's diagram answers", () => {
  it('the plain diagram parses', async () => {
    const mermaid = (await import('mermaid')).default
    mermaid.initialize({ ...MERMAID_CONFIG })
    await expect(mermaid.parse(fence(DIAGRAM_ANSWER))).resolves.toBeTruthy()
  })

  it('the rough diagram passes the address check and fails to parse', async () => {
    const source = fence(BROKEN_DIAGRAM_ANSWER)
    expect(() => checkSource(source)).not.toThrow()
    const mermaid = (await import('mermaid')).default
    mermaid.initialize({ ...MERMAID_CONFIG })
    await expect(mermaid.parse(source)).rejects.toThrow(/Parse error/)
  })

  // The Mermaid chart answer and the one-of-each answer the e2e draw test asks for. Parsing here catches a sample
  // typo at once; drawing (which needs a browser's layout) is e2e/diagram-types.spec.ts.
  it('the Mermaid chart answer holds a bar and line chart and a pie, each passing the address check and parsing', async () => {
    const mermaid = (await import('mermaid')).default
    mermaid.initialize({ ...MERMAID_CONFIG })
    const fences = [...MERMAID_CHART_ANSWER.matchAll(/```mermaid\n([\s\S]*?)\n```/g)].map(m => m[1]!)
    expect(fences.map(f => f.split(/\s/)[0])).toEqual(['xychart-beta', 'pie'])
    for (const f of fences) {
      expect(() => checkSource(f)).not.toThrow()
      await expect(mermaid.parse(f)).resolves.toBeTruthy()
    }
  })

  it('has one sample per type the prompt names, in its order, each its own type, passing the address check and parsing', async () => {
    const mermaid = (await import('mermaid')).default
    mermaid.initialize({ ...MERMAID_CONFIG })
    expect(Object.keys(DIAGRAM_SAMPLES)).toEqual([...DRAWN_DIAGRAM_TYPES])
    const fences = [...DIAGRAM_TYPES_ANSWER.matchAll(/```mermaid\n([\s\S]*?)\n```/g)].map(m => m[1]!)
    expect(fences).toEqual(DRAWN_DIAGRAM_TYPES.map(t => DIAGRAM_SAMPLES[t]))
    for (const type of DRAWN_DIAGRAM_TYPES) {
      const source = DIAGRAM_SAMPLES[type]
      expect(source.split(/\s/)[0], type).toBe(type)
      expect(() => checkSource(source), type).not.toThrow()
      await expect(mermaid.parse(source), type).resolves.toBeTruthy()
    }
  })

  // Each parses, so each really asks Mermaid for its address while drawn. The source check no longer refuses them;
  // Mermaid draws in the sandboxed frame, whose CSP stops the fetch (e2e/diagram-types.spec.ts checks nothing leaves).
  it('the diagrams that load images each parse as Mermaid and pass the source check to the sandboxed frame', async () => {
    const mermaid = (await import('mermaid')).default
    mermaid.initialize({ ...MERMAID_CONFIG })
    const fences = [...FETCH_ATTACK_ANSWER.matchAll(/```mermaid\n([\s\S]*?)\n```/g)].map(m => m[1]!)
    expect(fences).toEqual([...FETCH_ATTACK_SAMPLES])
    for (const source of fences) {
      await expect(mermaid.parse(source), source).resolves.toBeTruthy()
      expect(() => checkSource(source), source).not.toThrow()
      expect(source, 'its address is a probe the e2e test watches for').toContain('/fetch-probe/')
    }
  })
})
