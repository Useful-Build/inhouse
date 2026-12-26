// Memory is open at Watch. Ways it can fail, written first: a memory row still needs Act (locked at Watch), a
// memory row went missing (so the check passes on nothing), the Forget rows are empty, or the change opened some other
// row too (the literal list below is every row that still needs Act or Run).
import { expect, it, vi } from 'vitest'
import { testEnv } from './testing/env'

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
const { agent } = await import('../../agent')
const { settingsPage } = await import('./content')
const { SETTINGS_PAGES } = await import('./menu')

const rows = () => SETTINGS_PAGES.flatMap(p => settingsPage(p.id, testEnv(agent)).sections.flatMap(s => s.rows))

it('the memory rows need no stage', () => {
  const all = rows()
  const named = ['m:learn'].map(k => all.find(r => r.key === k))
  const titled = ['Add a team rule', 'Team memory'].map(t => all.find(r => r.title === t))
  for (const r of [...named, ...titled]) { expect(r).toBeDefined(); expect(r!.need, r!.title).toBe(0) }
  const forget = all.filter(r => r.kind === 'button' && r.value === 'Forget')
  expect(forget.length, 'the Forget rows exist').toBeGreaterThan(0)
  for (const r of forget) expect(r.need, r.title).toBe(0)
})

it('exactly these rows still need Act or Run', () => {
  const needing = rows().filter(r => r.need > 0).map(r => `${r.need}:${r.key ?? r.title}`)
  // The Notifications, Who approves what and Run limits rows left with their pages.
  expect(needing).toMatchInlineSnapshot(`
    [
      "1:Pause Inhouse agent",
    ]
  `)
})
