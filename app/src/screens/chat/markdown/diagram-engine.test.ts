// @vitest-environment jsdom
// The engine (S-02b): the source goes to the sandboxed diagram frame, never to a Mermaid in the app's own page, and the
// figure that comes back is tidied before anyone sees it. Ways it could break, written first: importing the engine (or a
// whole renderer) opens the frame; a figure skips tidySvg; two draws overlap in the frame and swap themes; a failed draw
// stops the next; a source the frame can't handle safely (a very long style line) reaches it; the error that reaches the
// card loses its type.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DiagramTheme } from './diagram-theme'
import { DiagramError } from './diagram-error'

const frame = vi.hoisted(() => ({ draw: vi.fn<(id: string, source: string, theme: DiagramTheme, scope: string) => Promise<string>>() }))
vi.mock('./diagram-frame', () => ({ drawInFrame: frame.draw }))
vi.mock('mermaid', () => { throw new Error('the app never loads Mermaid itself (S-02b)') })
vi.mock('../../../ui', () => ({ IconButton: () => null }))
vi.mock('../copy', () => ({ copyText: () => undefined }))
vi.mock('./diagram-svg', async orig => ({ ...(await orig<typeof import('./diagram-svg')>()), tidySvg: vi.fn((svg: string, label: string) => `${label}|${svg}`) }))

const theme: DiagramTheme = { dark: false, fontFamily: 'Geist', themeVariables: { primaryColor: 'fill-value' } }

describe('the diagram engine', () => {
  beforeEach(() => { frame.draw.mockReset() })

  it('opens nothing on import or for a text with no diagram, and sends each diagram to the frame', async () => {
    const { drawDiagram } = await import('./diagram-engine')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { createElement } = await import('react')
    renderToStaticMarkup(createElement((await import('./renderer')).Markdown, { text: '# Hi\n\n```sql\nselect 1\n```' }))
    expect(frame.draw).not.toHaveBeenCalled()
    frame.draw.mockResolvedValue('<svg/>')
    await expect(drawDiagram('flowchart LR\n  A[a<b] --> B', 'ih-diagram-x', 'Diagram 1', theme, 'chat-1')).resolves.toBe('Diagram 1|<svg/>')
    expect((await import('./diagram-svg')).tidySvg).toHaveBeenCalledWith('<svg/>', 'Diagram 1', 'ih-diagram-x', 'flowchart LR\n  A[a<b] --> B')
    expect(frame.draw).toHaveBeenCalledWith('ih-diagram-x', 'flowchart LR\n  A[a<b] --> B', theme, 'chat-1')
  })

  // Before S-02b these were refused here (Mermaid then laid figures out in the app's page); the frame can't fetch them.
  it.each([
    ['an address in its style', 'stateDiagram-v2\n  classDef x background-image:url(/logout)\n  class A x'],
    ['an image shape', 'flowchart LR\n  A@{ img: "/cdn-cgi/access/logout", label: "x" }'],
    ['an HTML label', 'flowchart LR\n  A[<b>x</b>] --> B'],
  ])('hands the frame a diagram with %s', async (_, source) => {
    const { drawDiagram } = await import('./diagram-engine')
    frame.draw.mockResolvedValue('<svg/>')
    await expect(drawDiagram(source, 'ih-diagram-h', 'Diagram 1', theme, 'chat-1')).resolves.toBe('Diagram 1|<svg/>')
    expect(frame.draw).toHaveBeenCalledTimes(1)
  })

  it('never sends a very long style line to the frame, and says why with a typed error', async () => {
    const { drawDiagram } = await import('./diagram-engine')
    const err = await drawDiagram(`flowchart LR\n${'style:#'.repeat(715)}`, 'ih-diagram-l', 'Diagram 1', theme, 'chat-1').catch((e: unknown) => e)
    expect(err).toBeInstanceOf(DiagramError)
    expect((err as DiagramError).why).toBe('long')
    expect(frame.draw).not.toHaveBeenCalled()
  })

  it('draws one at a time, so two draws in different themes never overlap in the frame', async () => {
    const { drawDiagram } = await import('./diagram-engine')
    let inFlight = 0
    let most = 0
    frame.draw.mockImplementation(async (id, _source, t) => {
      most = Math.max(most, ++inFlight)
      await new Promise(r => setTimeout(r, 5))
      inFlight--
      return `<svg data-id="${id}" data-dark="${t.dark}"/>`
    })
    const light: DiagramTheme = { dark: false, fontFamily: 'Geist', themeVariables: { darkMode: false } }
    const dark: DiagramTheme = { dark: true, fontFamily: 'Geist', themeVariables: { darkMode: true } }
    const [a, b] = await Promise.all([
      drawDiagram('flowchart LR\n A-->B', 'ih-diagram-a', 'Diagram 1', light, 'chat-1'),
      drawDiagram('flowchart LR\n A-->B', 'ih-diagram-b', 'Diagram 2', dark, 'chat-1'),
    ])
    expect(most).toBe(1)
    expect(a).toBe('Diagram 1|<svg data-id="ih-diagram-a" data-dark="false"/>')
    expect(b).toBe('Diagram 2|<svg data-id="ih-diagram-b" data-dark="true"/>')
  })

  it('a failed draw does not stop the next one, and its typed error reaches the card as it is', async () => {
    const { drawDiagram } = await import('./diagram-engine')
    const syntax = new DiagramError('syntax', 'Parse error on line 2')
    frame.draw.mockRejectedValueOnce(syntax).mockResolvedValueOnce('<svg/>')
    const [bad, good] = await Promise.allSettled([
      drawDiagram('nope', 'ih-diagram-c', 'Diagram 1', theme, 'chat-1'),
      drawDiagram('flowchart LR\n A-->B', 'ih-diagram-d', 'Diagram 2', theme, 'chat-1'),
    ])
    expect(bad).toEqual({ status: 'rejected', reason: syntax })
    expect(good).toEqual({ status: 'fulfilled', value: 'Diagram 2|<svg/>' })
  })
})
