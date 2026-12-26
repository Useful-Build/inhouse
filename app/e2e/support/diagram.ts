// What the two diagram specs read from the frame.
import type { Frame, Page } from '@playwright/test'

/** The policy the drawing page is written with (src/screens/chat/markdown/diagram-policy.ts), written out. */
export const bootPolicy = (script: string) => `default-src 'none'; script-src ${script}; style-src 'unsafe-inline'; img-src data:; font-src 'none'; media-src 'none'; ` +
  "connect-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"

/** The drawing frame (inside the app's wrapper page), where Mermaid runs. */
export async function drawingFrame(page: Page): Promise<Frame> {
  const wrapper = await page.locator('iframe[data-diagram-frame]').elementHandle()
  const inner = await (await wrapper!.contentFrame())!.locator('iframe').elementHandle()
  return (await inner!.contentFrame())!
}
