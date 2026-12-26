// What a settings page's builder is handed, as a person sees the demo: every action does nothing, and no Slack notices
// are read. A test passes only the fields it looks at. Types only from the app: these tests import it after their mocks.
import type { AgentClient } from '../../../agent/types'
import type { Env } from '../content'

const noop = () => {}

export function testEnv(agent: Pick<AgentClient, 'getSnapshot' | 'read' | 'me'>, over: Partial<Env> = {}): Env {
  return {
    agent: agent.getSnapshot(), data: agent.read(), spent: agent.read().usage.total,
    openSettings: noop, newChat: noop, goSkills: noop, togglePause: noop,
    theme: 'system', setTheme: noop, toast: noop, forget: noop, download: noop, setRole: noop,
    me: agent.me(), invite: noop, removeMember: noop, product: false, loadingMore: false, loadMore: noop, exportFromServer: null, exportDataFromServer: null,
    notify: { status: 'idle', list: null, available: null, pickerError: null, pickerLoading: false, truncated: false, canEdit: false, busy: false, add: noop, remove: noop, setAlerts: noop, setSummary: noop, retry: noop },
    ...over,
  }
}
