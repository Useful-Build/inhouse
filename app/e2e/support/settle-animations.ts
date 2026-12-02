// The one wait for "animations and transitions have finished", so a screenshot or a measurement never catches a frame on
// the way. Every spec that needs it imports `settleAnimations`; none writes its own `Animation.finished` line.
import type { Locator, Page } from '@playwright/test'

type Scope = { subtree: boolean }

/**
 * Runs in the browser (Playwright serializes it, so it can't use anything from this file). Called as `fn(scope)` for a page
 * (the whole document) and as `fn(element, scope)` for a locator.
 *
 * Waits until no finite, time-driven animation is `running`. A transition the browser cancels when a newer style change
 * replaces it (seen in CI: the `background-color` of a chat's trace-collapsible trigger) rejects its `finished` with an
 * AbortError. It's over, so look again for what runs now; any other rejection is a real error and is thrown. Infinite
 * animations (a pulsing dot) never end, and scroll-driven ones (ui-base's `scroll-fade`, on a ScrollTimeline) follow the
 * scroll position, not time, so both are skipped. No timer: the wait ends with the animations, or with the test's timeout.
 */
async function settleInBrowser(first: Scope | Element, second?: Scope): Promise<void> {
  const root = second ? (first as Element) : document
  const { subtree } = second ?? (first as Scope)
  const running = () => root.getAnimations({ subtree }).filter(a =>
    a.timeline instanceof DocumentTimeline && a.effect?.getTiming().iterations !== Infinity && a.playState === 'running')
  for (let now = running(); now.length > 0; now = running()) {
    await Promise.all(now.map(a => a.finished.catch(e => { if (!(e instanceof DOMException && e.name === 'AbortError')) throw e })))
  }
}

/**
 * Waits until the page's animations and transitions have finished (a page: every one in the document), or those on one
 * element (a locator; pass `{ subtree: true }` to include its descendants' too).
 */
export async function settleAnimations(page: Page): Promise<void>
export async function settleAnimations(target: Locator, options?: { subtree?: boolean }): Promise<void>
export async function settleAnimations(target: Page | Locator, options: { subtree?: boolean } = {}): Promise<void> {
  const scope: Scope = { subtree: options.subtree ?? false }
  if ('goto' in target) await target.evaluate(settleInBrowser, scope)
  else await target.evaluate(settleInBrowser, scope)
}
