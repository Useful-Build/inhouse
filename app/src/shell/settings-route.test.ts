// Where a Settings address opens. Ways it could break: an old address (the agent's answers, saved tasks and notices name it) opens
// a page that is gone, or a page of today is sent somewhere else.
import { expect, test } from 'vitest'
import { settingsTabs } from '../screens/settings/menu'
import { settingsRoute } from './settings-route'

test('every page of today opens as itself', () => {
  for (const tab of settingsTabs) expect(settingsRoute(tab)).toEqual({ page: 'settings', setTab: tab, setMenu: false })
})

test('a page that moved opens where it is now', () => {
  expect(settingsRoute('team-agent')).toEqual({ page: 'settings', setTab: 'team-general', setMenu: false })
  expect(settingsRoute('team-ceiling')).toEqual({ page: 'app', appKey: 'shopify', toolTab: 'permissions' })
  expect(['team-memory', 'memory', 'you-memory'].map(settingsRoute)).toEqual(['team', 'team', 'you'].map(memoryOf => ({ page: 'memory', memoryOf })))
})

test("a name that was never a page, even one every object has, is left for the app to say it isn't there", () => {
  for (const tab of ['billing', 'toString', '__proto__']) expect(settingsRoute(tab)).toEqual({ page: 'settings', setTab: tab, setMenu: false })
})
