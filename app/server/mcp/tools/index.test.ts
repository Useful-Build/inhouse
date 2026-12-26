// How the server's handlers are composed from areas. Ways it can fail, written down first: a tool with two handlers
// accepted (one silently wins); a registry tool with none accepted (it would fail only when called); a handler for a
// name outside the registry accepted. Names are literals here.
import { describe, expect, it } from 'vitest'
import { refusal } from '../server/tool.ts'
import type { ToolHandler } from '../server/tool.ts'
import { composeHandlers } from './index.ts'
import { z } from 'zod'

const h = (label: string): ToolHandler => ({ input: z.object({}), call: async () => refusal(label, label) })
const REGISTRY = ['memory_search', 'routine_list']

describe('composeHandlers', () => {
  it('a tool with two handlers fails, whichever order', () => {
    expect(() => composeHandlers([['memory', { memory_search: h('a') }], ['other', { memory_search: h('b') }]], REGISTRY)).toThrow('memory_search has two handlers (memory, other)')
    expect(() => composeHandlers([['a', { routine_list: h('a') }], ['b', { routine_list: h('b') }], ['memory', { memory_search: h('m') }]], REGISTRY)).toThrow('routine_list has two handlers (a, b)')
  })
  it('a registry tool with no handler fails; so does a handler outside the registry', () => {
    expect(() => composeHandlers([['routines', { routine_list: h('r') }]], REGISTRY)).toThrow('no handler for memory_search')
    expect(() => composeHandlers([['memory', { memory_search: h('m'), memory_drop: h('x') } as never]], REGISTRY)).toThrow("memory handles memory_drop, which isn't in the registry")
  })
})
