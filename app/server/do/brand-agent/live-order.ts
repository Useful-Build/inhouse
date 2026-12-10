// The live frames' order against the stored events (`SPEED_VERSION`). The runner stamps each frame with `after`, the
// last stored event's seq it had made when it read the frame, so a socket gets every frame right after the stored event
// it followed, never before it and never after a stored event that came later:
//   - `after` equal to the turn's last ingested seq: send now;
//   - greater: hold it until the stored events up to `after` are in (`stored`), the stored lane being the slower one;
//   - smaller: a later stored event is already out, and it holds those words whole: drop it.
// In memory only. A hold outgrows its cap or the object restarts: frames are dropped, the stored lane still carries
// every word, and the browser drops a block whose next offset doesn't fit.
import type { LiveWireFrame } from '../../../shared/protocol/index.ts'

/** Held frames per turn at most, in their text's UTF-16 units (a stalled stored lane drops the rest). */
export const LIVE_HOLD_MAX_CHARS = 64 * 1024

type Held = { frames: LiveWireFrame[]; chars: number }

const sizeOf = (f: LiveWireFrame) => (f.kind === 'text' ? f.text.length : 1)

export class LiveOrder {
  readonly #held = new Map<string, Held>()

  /** A batch from the runner, the turn's last ingested seq being `storedSeq`: the frames to send now, in order. */
  offer(turnId: string, storedSeq: number, frames: readonly LiveWireFrame[]): LiveWireFrame[] {
    const out: LiveWireFrame[] = []
    for (const f of frames) {
      if (f.after < storedSeq) continue
      // Once one frame waits, every later one waits behind it, even one whose `after` is already in.
      const held = this.#held.get(turnId)
      if (f.after === storedSeq && held === undefined) {
        out.push(f)
        continue
      }
      this.#hold(turnId, f)
    }
    return out
  }

  /** Stored event `seq` of the turn is out: the held frames it releases, in order (the stale ones dropped). */
  stored(turnId: string, seq: number): LiveWireFrame[] {
    const held = this.#held.get(turnId)
    if (held === undefined) return []
    const out: LiveWireFrame[] = []
    let i = 0
    for (; i < held.frames.length; i++) {
      const f = held.frames[i]
      if (f.after > seq) break
      if (f.after === seq) out.push(f)
    }
    if (i === held.frames.length) this.#held.delete(turnId)
    else {
      const rest = held.frames.slice(i)
      this.#held.set(turnId, { frames: rest, chars: rest.reduce((n, f) => n + sizeOf(f), 0) })
    }
    return out
  }

  /** Whether the turn has frames waiting on the stored lane. */
  holds(turnId: string): boolean {
    return this.#held.has(turnId)
  }

  /** The turn ended (or went away): its held frames go. */
  end(turnId: string): void {
    this.#held.delete(turnId)
  }

  #hold(turnId: string, f: LiveWireFrame) {
    const held = this.#held.get(turnId) ?? { frames: [], chars: 0 }
    if (held.chars + sizeOf(f) > LIVE_HOLD_MAX_CHARS) return
    held.frames.push(f)
    held.chars += sizeOf(f)
    this.#held.set(turnId, held)
  }
}
