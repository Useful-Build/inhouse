// On the test build (no container): who a connect card's tool is for, from the card to the connection the hub makes.
// The card itself is answered at the browser (a real one needs a turn, so a container: server/questions/connect.test.ts
// proves what a proposal stores); everything after its Connect click is real: the dialog, the Worker and the hub.
// It would fail if:
//  - a card for the Admin alone didn't say so, opened the dialog on Whole team, or ended as the team's connection;
//  - a plain card said anything but Whole team (its reason line promising otherwise), or ended as a personal connection;
//  - a name with no Latin letters couldn't be saved for Just me, or could for the whole team.
import type { Page } from '@playwright/test'
import { HOSTS } from '../../test/upstreams/mcp/wire.ts'
import { createChat } from '../api/chat-kit.ts'
import { actor, call, me } from '../api/kit.ts'
import { open, signInAs } from '../support/clients/real.js'
import { expect, test } from '../support/test-build/index.js'

const admin = actor('admin')
const HELPDESK = `https://${HOSTS.helpdesk}/mcp`
/** The fixtures' invented key, written out here (test/upstreams/mcp/helpdesk.ts): the spec doesn't import the code it checks. */
const HELPDESK_KEY = 'test-only-helpdesk-key-8a2c'
const QUESTION_ID = 'q_e2eConnectWhoCard00000'
const unique = () => `E2e ${crypto.randomUUID().replaceAll('-', '').slice(0, 10)}`

const made: string[] = []
test.afterEach(async ({ request, context }) => {
  for (const p of context.pages()) await p.unrouteAll({ behavior: 'ignoreErrors' })
  for (const id of made.splice(0)) {
    const r = await call(request, admin, 'DELETE', `/api/tools/connections/${id}`)
    expect([200, 404], r.text).toContain(r.status)
  }
})

/** The open card as the questions routes answer it, then answered once the page answers it. The answers sent are returned. */
async function serveCard(page: Page, card: Record<string, unknown>, memberId: string): Promise<unknown[]> {
  const answers: unknown[] = []
  const at = (ms: number) => ({ iso: new Date(ms).toISOString(), ms })
  const now = Date.now()
  const openCard = { id: QUESTION_ID, state: 'open', options: ['Connect', 'Not now'], askedAt: at(now), expiresAt: at(now + 3_600_000), answer: null, answeredBy: null, answeredAt: null, ...card }
  const answered = { ...openCard, state: 'answered', answer: 'Connect', answeredBy: memberId, answeredAt: at(now) }
  await page.route(url => url.pathname === '/api/questions', route => {
    const settled = new URL(route.request().url()).searchParams.has('settled')
    const items = answers.length === 0 ? (settled ? [] : [openCard]) : (settled ? [answered] : [])
    return route.fulfill({ json: { items } })
  })
  await page.route(url => url.pathname === `/api/questions/${QUESTION_ID}/answer`, route => {
    answers.push(route.request().postDataJSON())
    return route.fulfill({ json: answered })
  })
  return answers
}

for (const c of [
  { title: 'a "just me" card says Only you, opens on Just me and ends as a personal connection, under a name with no Latin letters', whoUses: 'me' as const, says: 'Only you', radio: 'Just me' },
  { title: 'a plain card says Whole team, whatever its reason line promises, and ends as a team connection', whoUses: undefined, says: 'Whole team', radio: 'Whole team' },
]) {
  test(c.title, async ({ page, context, request }) => {
    page.on('response', async r => {
      if (r.request().method() !== 'POST' || r.status() !== 201 || !new URL(r.url()).pathname.endsWith('/api/tools/connections')) return
      made.push(((await r.json()) as { id: string }).id)
    })
    const chatId = await createChat(request, admin)
    const answers = await serveCard(page, {
      chatId, question: 'Your help desk, set up for just you.',
      connect: { kind: 'address', address: HELPDESK, host: HOSTS.helpdesk }, ...(c.whoUses ? { connectWho: c.whoUses } : {}),
    }, (await me(request, admin)).memberId)
    await signInAs(context, 'admin')
    await open(page, 'admin', '#/approvals')

    const card = page.locator('[data-question]').filter({ has: page.locator('[data-connect]') })
    await expect(card.locator('[data-connect-who]')).toHaveText(c.says)
    await card.getByRole('button', { name: 'Connect', exact: true }).click()

    const signin = page.locator('[data-step="signin"]')
    await expect(signin).toContainText('connects with an API key.')
    const who = page.getByRole('radiogroup', { name: 'Who uses it' })
    await expect(who.getByRole('radio', { name: c.radio, exact: true })).toBeChecked()

    // This server reads its key from its own header, not the usual Authorization one.
    await signin.getByRole('button', { name: 'Edit where the key goes' }).click()
    await page.getByLabel('Header name', { exact: true }).fill('X-Api-Key')
    await page.getByLabel('Before the key', { exact: true }).fill('')
    // The key first, so from here only the name can hold Save.
    await page.getByLabel('API key', { exact: true }).fill(HELPDESK_KEY)
    const save = page.getByRole('button', { name: 'Save key and connect', exact: true })
    let name = unique()
    await signin.getByRole('button', { name: 'Edit name' }).click()
    const field = page.getByLabel('Name', { exact: true })
    if (c.whoUses === 'me') {
      name = '知識'
      await field.fill(name)
      // The same name is refused for the team, with why, and fine again for this Admin alone.
      await who.getByRole('radio', { name: 'Whole team', exact: true }).click()
      await expect(signin).toContainText('For the whole team, use at least 2 letters or numbers from A to Z')
      await expect(save).toBeDisabled()
      await who.getByRole('radio', { name: 'Just me', exact: true }).click()
      await expect(signin).not.toContainText('For the whole team')
      await expect(save).toBeEnabled()
    } else {
      await field.fill(name)
    }
    await save.click()

    // Connected with the defaults, the card answered and the page back on its task.
    await expect.poll(() => answers).toEqual([{ choice: 'Connect' }])
    await expect.poll(() => new URL(page.url()).hash).toContain(chatId)
    await expect.poll(() => made.length).toBe(1)
    const id = made[0]!
    const detail = await call(request, admin, 'GET', `/api/tools/connections/${id}`)
    expect(detail.json, detail.text).toMatchObject({ state: 'live', name })
    expect(detail.json.personal === true, detail.text).toBe(c.whoUses === 'me')
    if (c.whoUses === 'me') expect(id).toMatch(/^mcp:x[a-z0-9]{4}$/)
  })
}
