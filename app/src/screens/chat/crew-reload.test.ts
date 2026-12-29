// @vitest-environment jsdom
// A helper's face on a reload, drawn before the tools are read. Ways it can fail: it's white and then takes its colour; a
// connection takes a colour from its slug, which a person's own name for it gave; a colour from a tool list that wasn't
// read is kept; or one member's kept colours reach another's tab.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { StepsSummary } from '../../../shared/contract/trace'

const app = vi.hoisted(() => ({ data: {} as unknown }))
vi.mock('../../state/store', () => ({ useUi: () => false, useCtx: () => ({ data: app.data }) }))
const { CrewStack } = await import('./HelpersLine')
const { CREW_KEY } = await import('./crew-key')

declare global { var IS_REACT_ACT_ENVIRONMENT: boolean }
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const BOOKS = { 'mcp:books': { name: 'Our books', connection: { logo: 'stripe' } }, 'mcp:stripe': { name: 'Stripe', connection: {} } }
const tools = (status: 'loading' | 'ready' | 'error', details: object = {}, member = 'm_A') => { app.data = { meta: { currentUser: { id: member } }, tools: { details }, resources: { tools: { status } } } }
const crewed = (...calls: string[]): StepsSummary['helpers'] => ({ count: calls.length, failed: 0, crew: calls.map(tool => ({ tool, end: 'done' as const })) })

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>
const mount = () => { host = document.createElement('div'); document.body.append(host); root = createRoot(host) }
const leave = () => { act(() => root.unmount()); host.remove() }
beforeEach(() => { sessionStorage.clear(); mount() })
afterEach(leave)
const draw = (...calls: string[]) => {
  act(() => root.render(createElement(CrewStack, { frames: [], counted: crewed(...calls), stopped: false })))
  return [...host.querySelectorAll('[data-face]')].map(f => [f.getAttribute('data-face'), f.querySelector('circle')!.getAttribute('fill')])
}

test("the store's helper has its colour in the first frame, with no tool read and nothing kept", () => {
  tools('loading')
  const first = draw('mcp__apps__orders_search', 'mcp__apps__code_run')
  expect(first).toEqual([['store', 'var(--app-crew-store)'], ['math', 'var(--app-crew-math)']])
  tools('ready', { shopify: { name: 'Shopify' } })
  expect(draw('mcp__apps__orders_search', 'mcp__apps__code_run')).toEqual(first)
})

test("a connection's helper keeps through a reload the colour its address earned, whatever its slug says", () => {
  const calls = ['mcp__apps__books_charges_list', 'mcp__apps__stripe_charges_list'] as const
  tools('ready', BOOKS)
  const before = draw(...calls)
  expect(before.map(([kind]) => kind)).toEqual(['money', 'home'])
  leave()
  mount()
  tools('loading')
  expect(draw(...calls)).toEqual(before)
  tools('error')
  expect(draw(...calls)).toEqual(before)
})

test('a connection never seen read has no colour until the tools are, and none is kept from a list that was not read', () => {
  tools('loading')
  expect(draw('mcp__apps__stripe_charges_list')).toEqual([['waiting', 'var(--muted)']])
  tools('error')
  expect(draw('mcp__apps__stripe_charges_list')[0]![0]).toBe('home')
  expect(sessionStorage.getItem(CREW_KEY)).toBeNull()
})

test("kept colours that can't be read are left out, never drawn", () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  tools('loading')
  for (const bad of ['{', 'null', '{"member":"m_A","kinds":{"books":"purple"}}', '{"member":"m_A","kinds":null}']) {
    sessionStorage.setItem(CREW_KEY, bad)
    expect(draw('mcp__apps__books_charges_list')[0]![0], bad).toBe('waiting')
  }
  vi.restoreAllMocks()
})

test("a member's kept colours are never drawn for, nor kept with, the next member's in the same tab", () => {
  const books = 'mcp__apps__books_charges_list', desk = 'mcp__apps__desk_tickets_list'
  tools('ready', BOOKS)
  draw(books)
  tools('loading', {}, 'm_B')
  expect(draw(books)[0]![0]).toBe('waiting')
  tools('ready', { 'mcp:desk': { name: 'Desk', connection: { logo: 'gorgias' } } }, 'm_B')
  draw(desk)
  expect(JSON.parse(sessionStorage.getItem(CREW_KEY)!)).toEqual({ member: 'm_B', kinds: { desk: 'talk' } })
})
