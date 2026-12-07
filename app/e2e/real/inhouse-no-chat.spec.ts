// The Inhouse team's host on a brand (U-12, U-06) on the test build: the team may look, never chat. Signed in as the Inhouse
// team, every page is visited. It would fail if: a composer, New chat (sidebar, palette, ⌘⇧O, phone top bar), the bell,
// Upload or a request button showed (the server refuses each for this role, so a click could only fail); any request was
// answered 403 while the pages were visited (one door: the client never asks for brand data, its lists read as empty); or
// the old not-read line ("Not shown. Reading this needs support access from the brand.") came back.
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'

const OLD_NOT_READ = 'Not shown. Reading this needs support access from the brand.'
const NO_CHAT = "You're viewing this brand as the Inhouse team. Only its members can chat with the agent."

test('the Inhouse team sees no chat controls, no bell, no upload and no request buttons, and gets no 403 on any page', async ({ page, context }) => {
  const refused: string[] = []
  page.on('response', r => { if (r.status() === 403 && new URL(r.url()).pathname.startsWith('/api/')) refused.push(`${r.request().method()} ${new URL(r.url()).pathname}`) })
  await signInAs(context, 'inhouse')
  await open(page, 'inhouse', '#/today')
  const side = page.getByRole('complementary', { name: 'Sidebar' })

  await expect(page.locator('[data-no-chat]')).toHaveText(NO_CHAT)
  await expect(page.locator('[data-composer]')).toHaveCount(0)
  await expect(side.getByRole('button', { name: 'New chat' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^Notifications/ })).toHaveCount(0)
  await expect(side.getByRole('button', { name: 'Your Inhouse team' })).toHaveCount(0)
  // ⌘⇧O does nothing for this role.
  await page.locator('main').focus()
  await page.keyboard.press('ControlOrMeta+Shift+O')
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/today')
  // The palette offers no New chat.
  await page.keyboard.press('ControlOrMeta+k')
  const palette = page.getByRole('dialog', { name: 'Search' })
  await palette.getByRole('combobox').fill('new chat')
  await expect(palette.getByRole('option', { name: /New chat/ })).toHaveCount(0)
  await page.keyboard.press('Escape')

  for (const hash of ['#/chats', '#/activity', '#/routines', '#/library']) {
    await page.evaluate(h => { location.hash = h }, hash)
    await expect.poll(() => page.evaluate(() => location.hash), hash).toBe(hash)
    await expect(page.getByText(OLD_NOT_READ), hash).toHaveCount(0)
  }
  // Exact: the Library's "Uploaded by the team" place is a button too.
  await expect(page.getByRole('button', { name: 'Upload', exact: true })).toHaveCount(0)
  for (const hash of ['#/skills', '#/tools', '#/approvals', '#/usage']) {
    await page.evaluate(h => { location.hash = h }, hash)
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  }
  await expect(page.getByRole('button', { name: 'Request a tool' })).toHaveCount(0)
  expect(refused, 'no request was refused while the pages were visited').toEqual([])
})
