// The tools on a routine's row. Ways it can fail: the check's row counts fewer tools than its last run says it checked
// (Slack has no problem kinds and no switch, so no setting names it); a tool switched off since is still counted because
// the last run read it; Slack counts twice; or a tool the check can name has no logo file.
import { describe, expect, test } from 'vitest'
import { CHECK_TOOLS } from '../../shared/contract/today-kinds'
import { CHECK_OFF_SETTING } from '../../shared/contract/settings-table'
import type { RoutineDef } from '../agent'
import type { Ctx } from '../state/derive'
import { toolsOf } from './routine-lines'

const LOGO_FILES = Object.keys(import.meta.glob('../../public/logos/*.svg'))
const byAddress = (name: string, logo: string) => ({ name, connection: { id: `mcp:${logo}`, state: 'live', logo } })
const ctxOf = (off = ''): Ctx => ({
  agent: { settings: { [CHECK_OFF_SETTING]: off }, toolPaused: {} },
  data: { tools: {
    connected: ['shopify'], connection: {}, setup: {},
    details: { shopify: { name: 'Shopify' }, 'mcp:stripe': byAddress('Stripe', 'stripe'), 'mcp:klaviyo': byAddress('Klaviyo', 'klaviyo'), 'mcp:gorgias': byAddress('Gorgias', 'gorgias'), 'mcp:slackworkspace': byAddress('Slack workspace', 'slack') },
  } },
} as unknown as Ctx)
const check = (...tools: string[]) => ({ builtIn: true, last: { result: 'found 6 things', tools } } as unknown as RoutineDef)
const ALL = ['shopify', 'mcp:stripe', 'mcp:klaviyo', 'mcp:gorgias']

describe("the store check's row", () => {
  test('counts Slack once when its last run read it, each tool with its logo', () => {
    expect(toolsOf(ctxOf(), check(...ALL, 'mcp:slackworkspace', 'slack'))).toEqual({
      keys: [...ALL, 'mcp:slackworkspace'], names: ['Shopify', 'Stripe', 'Klaviyo', 'Gorgias', 'Slack workspace'], logos: ['shopify', 'stripe', 'klaviyo', 'gorgias', 'slack'],
    })
    expect(toolsOf(ctxOf(), check(...ALL)).keys).toEqual(ALL)
    expect(toolsOf(ctxOf(), { builtIn: true } as RoutineDef).keys).toEqual(ALL)
  })

  test('leaves out a tool switched off since, though the last run read it', () => {
    expect(toolsOf(ctxOf('stripe'), check(...ALL, 'slack')).logos).toEqual(['shopify', 'klaviyo', 'gorgias', 'slack'])
  })

  test.each(CHECK_TOOLS)('%s has a logo file', key => {
    expect(LOGO_FILES).toContain(`../../public/logos/${key}.svg`)
  })
})
