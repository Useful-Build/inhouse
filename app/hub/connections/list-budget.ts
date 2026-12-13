// One room for every connection's tools in a single list answer (read.ts `connectionReads.list`, write.ts
// `listWriteToolsMethod`), so a brand's connections together never break the answer that carries them, and one
// deadline for each connection's part of it, so one hung connection never holds up the rest (LIST_DEADLINE_MS).
//
// Why a room: each answer crosses a Workers RPC hop (ReadGateway.listTools, ConnectGateway.listWriteTools), and "the
// maximum serialized RPC limit is 32 MiB" (https://developers.cloudflare.com/workers/runtime-apis/rpc/, read
// 2026-12-11). A brand holds up to 20 connections of up to 2 MiB of tool JSON each (CONNECTION_CAPS): 40 MiB of
// UTF-8, more once serialized, so without a room one brand's list fails whole, and every MCP read listing and write with it.
//
// - Connections go in the index's order (by account id). One whose tools fit in the room left is listed whole; one that
//   doesn't is still listed, every tool by its own name and ids, but with our fixed words for its description and an
//   open schema (`cutTool`), and the cut is logged with its account id. A connection never looks empty, and the cut is
//   in the answer itself, where the caller and the model both read it. A later, smaller connection may still fit.
// - A list for one name (the per-call check, one connection) is never cut: one connection fits on its own.
// - The measure is V8's (the RPC serializer's) string cost: a string with any character past U+00FF is written two
//   bytes a character, so a mostly-English list with one arrow in it weighs twice its UTF-8. Counted over the whole
//   connection's JSON: twice its length when any character is past U+00FF, else its length.
// - The room is half the limit: the rest holds the cut tools (at most 20 x 500 entries of a few hundred bytes), the
//   compiled tools, and what the serializer writes beyond the JSON's own length (tags, small numbers, empty containers).
import { LIST_CUT_DESCRIPTION } from '../index/contract'
import { log } from '../index/log'

/**
 * How long one connection's object gets to answer its part of a list. The egress's `initialize` waits on the whole list
 * and the CLI gives up on it after 15 s (runner `session/env.ts`), then reconnects once into the same wait, so one hung
 * object (cold in a far region, a stuck renewal) would end every turn. Its stored snapshot is a storage read, well
 * inside this when the object is healthy.
 */
export const LIST_DEADLINE_MS = 3_000

/** What `beforeListDeadline` answers when the object didn't answer in time. */
export const LIST_TIMED_OUT: unique symbol = Symbol('list_timed_out')

/**
 * The answer, or LIST_TIMED_OUT once LIST_DEADLINE_MS passes first. A rejection is passed on for the caller's own skip.
 * The late answer is still awaited by the race, so its rejection is never unhandled; the timer goes when either lands.
 */
export async function beforeListDeadline<T>(answer: Promise<T>): Promise<T | typeof LIST_TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<typeof LIST_TIMED_OUT>(resolve => {
    timer = setTimeout(() => resolve(LIST_TIMED_OUT), LIST_DEADLINE_MS)
  })
  try {
    return await Promise.race([answer, deadline])
  } finally {
    clearTimeout(timer)
  }
}

/** The room, in `serializedCost` units, for the connections listed whole in one answer. */
export const LIST_ROOM_BYTES = 16 * 1024 * 1024

/** A cut tool's schema: an object, its fields not told. */
const OPEN_SCHEMA = { type: 'object' }

/** At least what `v` weighs in a serialized RPC message's strings (module header). */
export function serializedCost(v: unknown): number {
  const json = JSON.stringify(v) ?? ''
  return /[\u0100-\uffff]/.test(json) ? json.length * 2 : json.length
}

type Listed = { accountId: string; description: string; inputSchema: Record<string, unknown> }

/** A tool of a connection past the room: its name and ids, our description, an open schema. */
const cutTool = <T extends Listed>(t: T): T => ({ ...t, description: LIST_CUT_DESCRIPTION, inputSchema: { ...OPEN_SCHEMA } })

/** Each connection's tools (in the index's order), whole while the room holds them, cut past it (module header). */
export function withinListRoom<T extends Listed>(byConnection: readonly (readonly T[])[]): T[] {
  let left = LIST_ROOM_BYTES
  const out: T[] = []
  for (const tools of byConnection) {
    if (tools.length === 0) continue
    const cost = serializedCost(tools)
    if (cost <= left) {
      left -= cost
      out.push(...tools)
      continue
    }
    log('hub_internal', { accountId: tools[0]!.accountId, code: 'connection_list_cut' })
    out.push(...tools.map(cutTool))
  }
  return out
}
