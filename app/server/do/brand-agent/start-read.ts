// A turn start's reads (core-start.ts): each started once, when first asked for, and held as an answer or what it threw
// until the start judges it, so a read started early never rejects unseen.

/** A read's answer, or what it threw. */
export type Settled<T> = { ok: true; value: T } | { ok: false; error: unknown }
export type Read<T> = () => Promise<Settled<T>>
/** The turn's prompt as the start keeps it: a fixed one has no version. */
export type StartPrompt = { text: string; version: number | null; apps?: readonly string[] | null; actions?: boolean; toolStamp?: string }

/** `read`, started now, not when first asked for: a read only a later step waits for runs beside the ones before it. */
export function eager<T>(read: () => Promise<T>): Read<T> {
  const r = once(read)
  void r()
  return r
}

/** `read`, started the first time it is asked for; every later ask gets the same answer. */
export function once<T>(read: () => Promise<T>): Read<T> {
  let answer: Promise<Settled<T>> | undefined
  return () => (answer ??= read().then((value): Settled<T> => ({ ok: true, value }), (error: unknown): Settled<T> => ({ ok: false, error })))
}
