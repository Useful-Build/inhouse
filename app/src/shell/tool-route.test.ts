// Whether a link to a tool names one. Ways it can fail: the sign-in's return (`/tools/slack` before the tools are read) judged
// on the empty list, so it bounces to Tools with "That page doesn't exist" and two toasts stack; a stale key never judged
// unknown once the read has answered; a tool with a history here (disconnected, a refused first connect) not known.
import { describe, expect, test } from 'vitest'
import { toolName, toolRoute } from './tool-route'
import type { ToolsData } from '../agent/types'

const at = { iso: '2026-11-20T10:00:00.000Z', ms: Date.parse('2026-11-20T10:00:00.000Z') }
const detail = { name: 'Slack', desc: 'd', ex: [], read: 'r', draft: 'd', run: 'r', conn: 'c', site: 'slack.com' }
const tools = (over: Partial<ToolsData> = {}): ToolsData => ({ connected: [], channels: [], beingConnected: [], lastRead: { default: at }, catalog: [], details: {}, connection: {}, setup: {}, readDone: 0, ...over })

describe('toolRoute', () => {
  test('before the tools are read, an unlisted key waits (the sign-in return), it is not unknown', () => {
    expect(toolRoute(tools(), 'slack', 'loading')).toBe('wait')
  })
  test('once the read has worked, an unlisted key is unknown', () => {
    expect(toolRoute(tools(), 'stripe', 'ready')).toBe('unknown')
  })
  test('a read that failed says nothing about the key: it stays, and the page shows the failure (never a "page does not exist")', () => {
    expect(toolRoute(tools(), 'slack', 'error')).toBe('failed')
    expect(toolRoute(tools({ details: { slack: detail } }), 'slack', 'error')).toBe('known')
  })
  test('a tool or channel in the data is known, whatever the status', () => {
    expect(toolRoute(tools({ details: { slack: detail } }), 'slack', 'ready')).toBe('known')
    expect(toolRoute(tools({ details: { slack: detail } }), 'slack', 'loading')).toBe('known')
    expect(toolRoute(tools({ channels: [{ key: 'slack', name: 'Slack', desc: 'd', need: 1, since: at, site: 'slack.com' }] }), 'slack', 'ready')).toBe('known')
  })
  test('a connection by address (`mcp:<slug>`) is failed, not unknown, while its list was unreadable; any other key is judged as before', () => {
    const unreadable = tools({ connectionsUnreadable: true })
    expect(toolRoute(unreadable, 'mcp:kestrel', 'ready')).toBe('failed')
    expect(toolRoute(unreadable, 'stripe', 'ready')).toBe('unknown')
    expect(toolRoute(unreadable, 'mcp:Kestrel', 'ready'), 'a key that is no connection id').toBe('unknown')
    expect(toolRoute(tools(), 'mcp:kestrel', 'ready'), 'control: the list was read, and the key is not in it').toBe('unknown')
    expect(toolRoute(tools({ connectionsUnreadable: true, details: { 'mcp:kestrel': detail } }), 'mcp:kestrel', 'ready'), 'a listed one is known').toBe('known')
    expect(toolRoute(unreadable, 'mcp:kestrel', 'loading')).toBe('wait')
  })
  test("Slack's page is known once the read has worked, connected or not, and named before it", () => {
    expect(toolRoute(tools(), 'slack', 'ready')).toBe('known')
    expect(toolRoute(tools({ connectionsUnreadable: true }), 'slack', 'ready')).toBe('known')
    expect([toolName(tools(), 'slack'), toolName(tools(), 'stripe')]).toEqual(['Slack', undefined])
  })
  test('a key that only looks like an Object property is unknown', () => {
    expect(toolRoute(tools(), 'toString', 'ready')).toBe('unknown')
  })
})
