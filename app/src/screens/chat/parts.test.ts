import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test, vi } from 'vitest'
import { AgentPart } from './Parts'

vi.mock('../../state/store', () => ({
  useAgentData: () => ({ tools: { details: {}, catalog: [], channels: [] } }),
  useCtx: () => ({ agent: { settings: { 't:webfetch': 'api.example.test\ndocs.example.test' } } }),
  useUi: () => undefined,
}))
vi.mock('../../ui/chat', () => ({ SuggestionChip: () => null }))
// The app loads the renderer lazily (markdown/index.tsx); this test renders it directly.
vi.mock('./markdown', async () => ({ Markdown: (await import('./markdown/renderer')).Markdown }))

test('AgentPart enables links to WebFetch hosts only after streaming ends', () => {
  const text = '[Listed](https://docs.example.test/guide) [Unlisted](https://other.example.test/guide) [HTTP](http://docs.example.test/guide)'
  const render = (streaming: boolean) => renderToStaticMarkup(createElement(AgentPart, {
    // Checked by the server (S-26 round 1): only a checked answer prints a blocked link's address.
    part: { type: 'text', text, linksChecked: true } as never,
    id: 'answer',
    trace: 'trace',
    streaming,
  }))

  const partial = render(true)
  expect(partial).not.toMatch(/<a\b/)
  // S-26: a link that may not open (every link while streaming) shows its address as text.
  expect(partial).toContain('>Listed (https://docs.example.test/guide) Unlisted (https://other.example.test/guide) HTTP (http://docs.example.test/guide)</p>')

  const complete = render(false)
  expect(complete.match(/<a\b/g)).toHaveLength(1)
  expect(complete).toContain('href="https://docs.example.test/guide"')
  expect(complete).toContain('>Listed</a> Unlisted (https://other.example.test/guide) HTTP (http://docs.example.test/guide)</p>')
})

const renderPart = (part: unknown) => renderToStaticMarkup(createElement(AgentPart, { part: part as never, id: 'answer', trace: 'trace' }))

test('S-26: only an answer the server checked prints a blocked link\'s address; one stored before the check shows its label only', () => {
  const text = 'Before: [Unlisted](https://other.example.test/guide?ref=a1).'
  // An answer stored before the answer check (no mark) next to one the check passed.
  expect(renderPart({ type: 'text', text })).toContain('>Before: Unlisted.</p>')
  expect(renderPart({ type: 'text', text, linksChecked: true })).toContain('>Before: Unlisted (https://other.example.test/guide?ref=a1).</p>')
})

test('S-26: an address with a user name or password never shows, checked or not', () => {
  for (const url of ['https://user:pw@other.example.test/x', 'https://user@other.example.test/x', 'https://docs.example.test@other.example.test/x']) {
    const html = renderPart({ type: 'text', text: `See [Report](${url}) now.`, linksChecked: true })
    expect(html).not.toMatch(/<a\b/)
    expect(html).toContain('>See Report now.</p>')
  }
})

test('S-26: a link the person typed (read once in its turn) on an unlisted host shows as text, never a link', () => {
  const html = renderPart({ type: 'text', text: 'You sent https://typed.example.test/page?id=7 and [it](https://typed.example.test/page?id=7).', linksChecked: true })
  expect(html).not.toMatch(/<a\b/)
  expect(html).toContain('>You sent https://typed.example.test/page?id=7 and it (https://typed.example.test/page?id=7).</p>')
})

test('a stored answer draws without the job engine\'s done line; the same words mid-text stay', () => {
  const done = renderPart({ type: 'text', text: 'All done.\nTask complete.' })
  expect(done).toContain('>All done.</p>')
  expect(done).not.toContain('Task complete')

  const mid = renderPart({ type: 'text', text: 'The line "Task complete." ends a job.\n\nMore follows.' })
  expect(mid).toContain('ends a job.')
  expect(mid).toContain('More follows.')
})

// A worded control in a chat says what it does: no tooltip repeats it (kept only on icon-only controls).
test('the work row opens every step with no tooltip', () => {
  const out = renderPart({ type: 'workRow', text: 'Checked 3 orders' })
  expect(out).toContain('aria-label="Checked 3 orders. See every step"')
  expect(out).not.toContain('tooltip')
})
