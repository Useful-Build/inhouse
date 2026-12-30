// Turns a recording into text while the person still talks, so that little or nothing is left to do when they press
// Finish. At every short pause the open piece is transcribed as if they had stopped there. If they did, that's the text. If
// they talk on, it's thrown away, unless the model ended a sentence there: then the piece is settled, and the next one
// starts after it. No browser in it: it gets blocks of sound, and something that transcribes them.
import { endsSentence } from '../../shared/dictation/clean.ts'
import { BLOCK_SECONDS, cutAt, quietAtEnd, SILENCE } from './pauses.ts'

/** A pause this long may be the end: the words are guessed ahead from here. */
const GUESS_PAUSE = 0.2 / BLOCK_SECONDS
/** A piece is settled early only with this much voice in it: enough words for the model to hear them in context, and never just a cough. */
const MIN_VOICE = 2 / BLOCK_SECONDS
/** A piece shorter than this is a click, not a word. */
const MIN_PIECE = 0.3 / BLOCK_SECONDS

/** Sound on its way to being text. */
export interface Clip {
  text: Promise<string>
  /** Nobody needs the text any more: `text` rejects, and the model stops as soon as it can. */
  cancel(): void
}

export interface Pieces {
  hear(block: Float32Array, loudness: number): void
  /** Nothing more is said: the text of each piece, in the order they were said. Silent ones are left out. */
  end(): Promise<string>[]
  /** Nobody wants the text. */
  drop(): void
}

export function makePieces(transcribe: (blocks: readonly Float32Array[]) => Clip): Pieces {
  const texts: Promise<string>[] = []
  /** The open piece. */
  let sound: Float32Array[] = []
  let loudness: number[] = []
  /** The last time the open piece was transcribed ahead: its first `blocks` blocks. */
  let guess: { clip: Clip; blocks: number; done: boolean } | null = null

  const voiceIn = (from: number, to: number): number => loudness.slice(from, to).filter(l => l >= SILENCE).length
  /** Nobody spoke since the guess, so it has every word of the open piece. */
  const guessed = (): boolean => guess !== null && voiceIn(guess.blocks, loudness.length) === 0
  const cutOff = (blocks: number) => {
    sound = sound.slice(blocks)
    loudness = loudness.slice(blocks)
    guess = null
  }
  const settle = (g: NonNullable<typeof guess>) => {
    texts.push(g.clip.text)
    // The next piece starts inside the pause, so a soft first sound isn't lost.
    cutOff(g.blocks - Math.floor(GUESS_PAUSE / 2))
  }
  const forget = () => { if (guess && !guess.done) guess.clip.cancel() }
  const finish = (blocks: number) => {
    if (guess && guessed()) { settle(guess); return }
    forget()
    if (blocks >= MIN_PIECE && voiceIn(0, blocks) > 0) texts.push(transcribe(sound.slice(0, blocks)).text)
    cutOff(blocks)
  }
  const guessNow = () => {
    const g = { clip: transcribe(sound.slice()), blocks: sound.length, done: false }
    guess = g
    g.clip.text.then(text => {
      g.done = true
      if (guess === g && voiceIn(0, g.blocks) >= MIN_VOICE && endsSentence(text)) settle(g)
    }, () => { g.done = true }) // Whoever needs this text hears why it failed.
  }

  return {
    hear(block, loud) {
      sound.push(block)
      loudness.push(loud)
      const cut = cutAt(loudness)
      if (cut > 0) finish(cut)
      // One guess at a time. The one that's running may still settle its part, which leaves less for the next.
      else if ((!guess || guess.done) && sound.length >= MIN_PIECE && quietAtEnd(loudness) >= GUESS_PAUSE && voiceIn(0, loudness.length) > 0 && !guessed()) guessNow()
    },
    end() {
      finish(sound.length)
      return texts
    },
    drop() { forget(); cutOff(sound.length) },
  }
}
