// The product-only surfaces, as pure decisions.
import { describe, expect, it } from 'vitest'
import { usageView } from './product-flow'

describe('PR-2 product-only surface guards', () => {
  it('Usage shows LoadError on error, waits while loading in product, and keeps demo Loading skeletons ready', () => {
    expect(usageView(false, { status: 'error' })).toBe('error')
    expect(usageView(true, { status: 'error' })).toBe('error')
    expect(usageView(false, { status: 'loading' })).toBe('loading')
    expect(usageView(true, { status: 'loading' })).toBe('ready')
    expect(usageView(false, { status: 'ready' })).toBe('ready')
  })
})
