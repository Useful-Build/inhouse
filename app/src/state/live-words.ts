// A chat's live words: the answer's text as the model writes it and the turn's state (thinking, writing), from the run's
// live frames (`AgentClient.attach`'s `onLive`). Never stored and never replayed: a reload, a reopened chat and a v1
// server show the stored parts as before. The server sends each frame in the order of the stored events around it, so the
// rules here are plain:
//   - a block's text grows only at its end: a frame at any other offset drops the block (a frame was lost);
//   - any stored event of the turn drops the live text (its stored part, or a step after it, holds those words), and the
//     blocks it had are closed, so a late frame of one never shows it again;
//   - the turn's end (finished or cancelled), the person's Stop, or the run's end, drops everything.
// The newest live state is kept until the turn's next stored event, so the status line says whichever is newer.
import { useSyncExternalStore } from 'react'
import type { LiveFrame, RunFrame } from '../agent/types'

type LiveState = Extract<LiveFrame, { kind: 'state' }>['state']

export interface LiveTurn {
  turnId: string
  /** The newest live state since the turn's last stored event, or null. */
  state: LiveState | null
  /** The text being written, block by block, in block order. */
  blocks: readonly { block: number; text: string }[]
  /** Blocks below this are closed (stored or dropped): their frames are ignored. */
  from: number
  /** The turn ended: nothing of it shows again. */
  over: boolean
}

const fresh = (turnId: string): LiveTurn => ({ turnId, state: null, blocks: [], from: 0, over: false })
const ended = (t: LiveTurn): LiveTurn => ({ ...t, state: null, blocks: [], over: true })

/** The turn after `frames` (the same object when nothing changed). Pure. */
export function withFrames(cur: LiveTurn | undefined, frames: readonly LiveFrame[]): LiveTurn | undefined {
  let t = cur
  for (const f of frames) {
    if (t === undefined || t.turnId !== f.turnId) t = fresh(f.turnId)
    if (t.over) continue
    if (f.kind === 'state') {
      if (t.state !== f.state) t = { ...t, state: f.state }
      continue
    }
    if (f.block < t.from) continue
    const i = t.blocks.findIndex(b => b.block === f.block)
    const held = i < 0 ? 0 : t.blocks[i].text.length
    if (f.offset !== held) {
      // A lost frame: the block's live text goes, and the stored part brings it whole.
      t = { ...t, blocks: t.blocks.filter(b => b.block > f.block), from: f.block + 1 }
      continue
    }
    const blocks = i < 0
      ? [...t.blocks, { block: f.block, text: f.text }].sort((a, b) => a.block - b.block)
      : t.blocks.map((b, j) => (j === i ? { block: b.block, text: b.text + f.text } : b))
    t = { ...t, blocks }
  }
  return t
}

/**
 * The turn after a stored event. `shown`: the message id of a text part that replaced live words already on screen (its
 * reveal is skipped: the words are there).
 */
export function withStored(cur: LiveTurn | undefined, ev: RunFrame['event']): { turn: LiveTurn | undefined; shown: string | null } {
  if (cur === undefined) return { turn: cur, shown: null }
  if (ev.type === 'run.finished') return { turn: undefined, shown: null }
  if (!('turnId' in ev) || ev.turnId !== cur.turnId) return { turn: cur, shown: null }
  const hadWords = cur.blocks.some(b => b.text.length > 0)
  const shown = ev.type === 'part' && ev.part.type === 'text' && hadWords ? ev.messageId : null
  if (ev.type === 'turn.finished' || ev.type === 'turn.cancelled') return { turn: ended(cur), shown }
  if (cur.blocks.length === 0 && cur.state === null) return { turn: cur, shown }
  const from = Math.max(cur.from, ...cur.blocks.map(b => b.block + 1))
  return { turn: { ...cur, state: null, blocks: [], from }, shown }
}

// ---------- the live words of each chat this tab follows ----------

const chats = new Map<string, LiveTurn>()
/** Text parts whose words showed live, by chat: their reveal is skipped (reveal.ts). A few chats at most. */
const shownParts = new Map<string, Set<string>>()
const SHOWN_CHATS = 20
const listeners = new Set<() => void>()
const tell = () => listeners.forEach(l => l())

function put(chat: string, t: LiveTurn | undefined) {
  if (chats.get(chat) === t) return
  if (t === undefined) chats.delete(chat)
  else chats.set(chat, t)
  tell()
}

export const liveWords = {
  /** A run's live frames for `chat`. */
  take(chat: string, frames: readonly LiveFrame[]): void {
    put(chat, withFrames(chats.get(chat), frames))
  },
  /** A stored event of `chat`'s run, before it is drawn. */
  stored(chat: string, ev: RunFrame['event']): void {
    const r = withStored(chats.get(chat), ev)
    if (r.shown !== null) {
      const set = shownParts.get(chat) ?? new Set<string>()
      shownParts.delete(chat)
      shownParts.set(chat, set.add(r.shown))
      if (shownParts.size > SHOWN_CHATS) shownParts.delete(shownParts.keys().next().value as string)
    }
    put(chat, r.turn)
  },
  /** The person stopped the chat's answer: its words go at once, and nothing more of the turn shows. */
  stopped(chat: string): void {
    const t = chats.get(chat)
    if (t !== undefined && !t.over) put(chat, ended(t))
  },
  /** The chat's live words now (undefined: none). */
  of: (chat: string): LiveTurn | undefined => chats.get(chat),
  /** The chat's run is no longer followed here. */
  drop(chat: string): void {
    put(chat, undefined)
  },
  /** Everything (a reset of the demo, a test). */
  clear(): void {
    chats.clear()
    shownParts.clear()
    tell()
  },
}

/** Whether part `id` of `chat` showed its words live (its reveal is skipped). */
export const shownLive = (chat: string, id: string): boolean => shownParts.get(chat)?.has(id) ?? false

const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => { listeners.delete(l) }
}

/**
 * What `select` makes of `chat`'s live words, redrawing the caller only when that changes: the answer is a string or null
 * (the snapshot must be the same value while nothing changed), so a screen that needs the turn's kind, not its words,
 * isn't redrawn by each batch of them.
 */
export function useLiveSelect<T extends string | null>(chat: string | null | undefined, select: (t: LiveTurn | undefined) => T): T {
  return useSyncExternalStore(subscribe, () => select(chat == null ? undefined : liveWords.of(chat)))
}

/** The live words of `chat` (undefined: none). */
export function useLiveTurn(chat: string | null | undefined): LiveTurn | undefined {
  return useSyncExternalStore(subscribe, () => (chat == null ? undefined : liveWords.of(chat)))
}
