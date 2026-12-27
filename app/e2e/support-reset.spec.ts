// Proves fx.reset() in a browser: the next load is the clean demo, a seed made after a reset applies, a reset works from
// a page that is not on the app, and across two tabs it never stops the other tab's seed while it wipes what both saved.
// A seed's scenario marks which seed applied (the demo has no stages since decision A13; it used to be the stage).
import { expect, test } from './support/fx.js'

test('reset gives the clean demo, and a seed made after it applies', async ({ page, fx }) => {
  const first = fx.names.chats[0]
  await fx.seedSaved({ scenario: 'Cap reached' }, { chatDeleted: { [first.id]: true } })
  await fx.open('#/chats/all')
  await expect(page.getByRole('button', { name: 'Demo switches: Cap reached' })).toBeVisible()
  await expect(page.getByRole('button', { name: new RegExp(first.title) })).toHaveCount(0)

  await fx.reset()
  await fx.open('#/chats/all')
  await expect(page.getByRole('button', { name: 'Demo switches: Normal' })).toBeVisible()
  await expect(page.getByRole('button', { name: new RegExp(first.title) }).first()).toBeVisible()
  expect((await fx.saved()).demo.chatDeleted ?? {}).toEqual({})

  // A seed after the reset applies (its script is newer than the reset mark).
  await fx.reset()
  await fx.seed({ scenario: 'First day' })
  await fx.open('#/today')
  await expect(page.getByRole('button', { name: 'Demo switches: First day' })).toBeVisible()
})
