// @vitest-environment jsdom
// The change history's failed download over the app's real toasts. It would fail if clicking again while one download was
// on its way told the same failure once per click.
import { expect, test, vi } from 'vitest'
import { AgentError } from '../../agent/types'
import { testEnv } from './testing/env'

const { agent } = await import('../../agent')
const { settingsPage } = await import('./content')
const { useUi } = await import('../../state/store')

test('two clicks on one failing download show one toast', async () => {
  useUi.setState({ toasts: [] })
  const shared = Promise.reject(new AgentError('unavailable', 'x'))
  const page = settingsPage('team-audit', testEnv(agent, { exportFromServer: () => shared, toast: (text, opts) => useUi.getState().showToast(text, opts) }))
  page.action!.onClick!()
  page.action!.onClick!()
  await vi.waitFor(() => expect(useUi.getState().toasts).not.toHaveLength(0))
  expect(useUi.getState().toasts).toHaveLength(1)
})
