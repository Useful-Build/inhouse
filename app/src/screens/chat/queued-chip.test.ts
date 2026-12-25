import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import type { QueuedMsg } from '../../state/store'
import { TooltipProvider } from '@/components/ui/tooltip'

vi.mock('../../state/store', () => ({ useUi: (pick: (s: { phone: boolean }) => unknown) => pick({ phone: false }) }))

const { QueuedChip } = await import('./QueuedChip')
const nothing = () => undefined
const chip = (over: Partial<QueuedMsg>, waiting = false) => renderToStaticMarkup(createElement(TooltipProvider, null, createElement(QueuedChip, {
  q: { id: 'q1', text: 'Only the outlet', model: null, paused: true, ...over }, editing: false, waiting, onEdit: nothing, onSendNow: nothing, onRemove: nothing,
})))

// A waiting message that came back from a reload without its file or quote: Send now sends the words alone.
describe('a waiting message that lost what it carried', () => {
  test.each([
    ['its files', { lostFiles: true }, 'Its files weren&#x27;t kept. Only the words will be sent.'],
    ['its quote', { lostQuote: true }, 'Its quote wasn&#x27;t kept. Only the words will be sent.'],
    ['both', { lostFiles: true, lostQuote: true }, 'Its files and quote weren&#x27;t kept. Only the words will be sent.'],
  ] as const)('says so when %s', (_name, lost, says) => {
    const html = chip(lost)
    expect(html).toContain(says)
    const id = /id="([^"]+)" data-queued-lost/.exec(html)?.[1]
    expect(id, 'the line has an id').toBeTruthy()
    expect(/<button[^>]*data-queued-send[^>]*>/.exec(html)?.[0], 'and Send now is described by it').toContain(`aria-describedby="${id}"`)
  })

  test('says so while the chat waits for an answer too, when it can only be removed', () => {
    const html = chip({ lostFiles: true }, true)
    expect(html).toContain('data-queued-lost')
    expect(html).not.toContain('data-queued-send')
    expect(/<button[^>]*aria-label="Edit queued message[^>]*>/.exec(html)?.[0]).toContain('disabled=""')
    expect(/<button[^>]*data-queued-remove[^>]*>/.exec(html)?.[0]).not.toContain('disabled=')
  })

  test('says nothing when nothing was lost', () => {
    expect(chip({})).not.toContain('kept')
    expect(chip({})).not.toContain('aria-describedby')
  })
})
