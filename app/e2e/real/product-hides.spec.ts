// The product hides what only the demo wires (`demo !== null` at each call site): the composer's "From Google
// Drive" and "Screenshot of this page" (so "+" opens the file picker itself on a computer), the account menu's Help and
// guides, and an open task's Export. Dropping a guard fails here. Each hidden item is checked next to one that must show, so an empty or closed menu
// can't pass. The demo shows all of them (e2e/not-connected-stubs.spec.ts, e2e/help-account-menu.spec.ts,
// e2e/chats-manage.spec.ts).
import { createChat } from '../api/chat-kit.ts'
import { actor } from '../api/kit.ts'
import { expect, test } from '../support/test-build/index.js'
import { open, signInAs } from '../support/clients/real.js'
import { settleAnimations } from '../support/settle-animations.js'

test("The product's composer and account menu leave out the demo-only items", async ({ page, context }) => {
  await signInAs(context, 'admin')
  await open(page, 'admin', '#/today')
  const phone = (page.viewportSize()?.width ?? 1440) < 600
  const composer = page.locator('[data-composer]')
  await expect(composer).toBeVisible()

  // Dictate is wired in the product (route 173): it sits in the composer's row on a computer (a phone's slim row never has it).
  if (!phone) {
    await expect(composer.getByRole('button', { name: 'Dictate' })).toBeVisible()
  }

  if (phone) {
    // "+" keeps its menu, with Upload files and neither demo stub.
    await composer.getByRole('button', { name: /^Attach/ }).click()
    const attach = page.getByRole('menu')
    await expect(attach.getByRole('menuitem', { name: /Upload files/ })).toBeVisible()
    await expect(attach.getByRole('menuitem', { name: /From Google Drive/ })).toHaveCount(0)
    await expect(attach.getByRole('menuitem', { name: /Screenshot of this page/ })).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expect(attach).toHaveCount(0)
  } else {
    // With both stubs gone files are the only choice, so one press of "+" opens the picker, and no menu.
    const plus = composer.getByRole('button', { name: 'Upload files', exact: true })
    await expect(plus).not.toHaveAttribute('aria-haspopup')
    // Its tooltip says so, with the types; a picture of it in each theme goes to the run's artifacts.
    const tip = page.getByRole('tooltip')
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme })
      await expect(page.locator('html')).toHaveClass(scheme === 'dark' ? /\bdark\b/ : /^(?!.*\bdark\b)/)
      await plus.hover()
      await expect(tip).toHaveText('Upload filesPDF, spreadsheets, images, invoices')
      await settleAnimations(page)
      await page.screenshot({ path: test.info().outputPath(`upload-files-${scheme}.png`) })
      await page.mouse.move(0, 0)
      await expect(tip).toHaveCount(0)
    }
    await page.emulateMedia({ colorScheme: 'light' })
    const picker = page.waitForEvent('filechooser')
    await plus.click()
    const chooser = await picker
    await expect(page.getByRole('menu')).toHaveCount(0)
    await chooser.setFiles({ name: 'stock.csv', mimeType: 'text/csv', buffer: Buffer.from('sku,qty\nmug,12\n') })
    await expect(composer.getByText('stock.csv')).toBeVisible()
  }

  // The account menu: Your settings, and no Help and guides.
  if (phone) await page.getByRole('button', { name: 'Menu' }).click()
  await page.getByRole('complementary', { name: 'Sidebar' }).getByRole('button', { name: /account and settings/i }).click()
  const account = page.getByRole('menu', { name: 'Account' })
  await expect(account.getByRole('menuitem', { name: 'Your settings' })).toBeVisible()
  await expect(account.getByRole('menuitem', { name: 'Help and guides' })).toHaveCount(0)
})

test("The product's task menu has no Export", async ({ page, context, request }) => {
  const id = await createChat(request, actor('admin'), undefined, 'Product hides export')
  await signInAs(context, 'admin')
  await open(page, 'admin', `#/chats/${id}`)
  await page.locator('header').getByRole('button', { name: /^Task actions/ }).click()
  const menu = page.getByRole('menu', { name: 'Task actions' })
  await expect(menu.getByRole('menuitem', { name: 'Copy link' })).toBeVisible()
  await expect(menu.getByRole('menuitem', { name: 'Export' })).toHaveCount(0)
})
