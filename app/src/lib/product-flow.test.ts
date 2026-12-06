// The product-only surfaces, as pure decisions, since the repo has no DOM test setup (no jsdom or testing library;
// adding one is an orchestrator change to package.json).
import { describe, expect, it } from 'vitest'
import { showChatExport, showComposerDemoStubs, showHelpAndGuides, showLocalAnswerControls, showSendToChannel, usageView } from './product-flow'

describe('PR-2 product-only surface guards', () => {
  it('hides demo stubs, Help and guides, chat export and local answer controls in product while keeping them in demo', () => {
    expect(showChatExport(false)).toBe(false)
    expect(showChatExport(true)).toBe(true)
    expect(showComposerDemoStubs(false)).toBe(false)
    expect(showComposerDemoStubs(true)).toBe(true)
    expect(showHelpAndGuides(false)).toBe(false)
    expect(showHelpAndGuides(true)).toBe(true)
    expect(showLocalAnswerControls(false)).toBe(false)
    expect(showLocalAnswerControls(true)).toBe(true)
    // Pinned to Act, the product would otherwise offer a send that only toasts the demo's words.
    expect(showSendToChannel(false)).toBe(false)
    expect(showSendToChannel(true)).toBe(true)
  })

  it('Usage shows LoadError on error, waits while loading in product, and keeps demo Loading skeletons ready', () => {
    expect(usageView(false, { status: 'error' })).toBe('error')
    expect(usageView(true, { status: 'error' })).toBe('error')
    expect(usageView(false, { status: 'loading' })).toBe('loading')
    expect(usageView(true, { status: 'loading' })).toBe('ready')
    expect(usageView(false, { status: 'ready' })).toBe('ready')
  })
})
