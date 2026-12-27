// An answer's steps line sits above its card, collapsed ("Worked for 9s"). Opening it lists the
// steps in place; its Details link opens the trace window.
import { expect, type Locator } from '@playwright/test'
import { settleAnimations } from './settle-animations.js'

/** Opens the answer's step list from its steps line, then follows Details into the trace window. */
export async function openTraceFrom(line: Locator): Promise<void> {
  await line.click()
  await expect(line).toHaveAttribute('aria-expanded', 'true')
  const details = line.locator('xpath=..').getByRole('button', { name: 'Details', exact: true })
  // The list opens with a height animation: click Details once it has settled, so the conversation's scroll and the
  // pointer left over the trace window (the pop-trace screenshot) are the same every run.
  await settleAnimations(details.locator('xpath=ancestor::*[@data-slot="trace-collapsible-content"][1]'), { subtree: true })
  await details.click()
}

/** Check before the first paint. Once the list grows to its full height, even a scrolled box reads zero. */
export async function checkOpeningList(trigger: Locator, action: 'focus Details' | 'scroll') {
  const opening = await trigger.evaluate(async (button, action) => {
    if (!(button instanceof HTMLButtonElement)) throw new Error('Expected a list trigger button')
    button.click()
    // Let React commit the click without yielding to another frame.
    await Promise.resolve()
    const content = document.getElementById(button.getAttribute('aria-controls')!)!
    if (action === 'focus Details') {
      const details = Array.from(content.querySelectorAll('button')).find(b => b.textContent?.trim().startsWith('Details'))!
      details.focus()
      if (document.activeElement !== details) throw new Error('Details did not receive focus')
    } else {
      // Sources and plain trace details have no tab stop. Try to scroll the opening box to its last row.
      content.scrollTop = content.scrollHeight
    }
    return { clipped: content.scrollHeight > content.clientHeight, scrollTop: content.scrollTop }
  }, action)
  expect(opening).toEqual({ clipped: true, scrollTop: 0 })
}
