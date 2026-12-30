// Turns a recording into text while the person still talks, so that less is left to do when they press Finish. At every
// short pause the open piece is transcribed as if they had stopped there: a guess. If they did stop, that's the text. If
// they talk on, the next guess hears past that pause, and says whether the words before it stand. Where they do, the piece
// is cut, and the next one starts after it. No browser in it: it gets blocks of sound, and something that transcribes them.
import { splitAfter } from '../../shared/dictation/clean.ts'
import { BLOCK_SECONDS, cutAt, hushOf, quietAtEnd, SILENCE } from './pauses.ts'

/** A pause this long may be the end: the words are guessed from here. */
const GUESS_PAUSE = 0.2 / BLOCK_SECONDS
/** Cutting early leaves less to do after Finish, and costs the next piece its context. */
const CUT_EARLY = false
/** The voice a piece needs before it's cut after a sentence, and inside one, where the next piece misses its start. */
const MIN_VOICE = { late: { sentence: 12 / BLOCK_SECONDS, clause: 12 / BLOCK_SECONDS }, early: { sentence: 2 / BLOCK_SECONDS, clause: 5 / BLOCK_SECONDS } }
/** A piece shorter than this is a click, not a word. */
const MIN_PIECE = 0.3 / BLOCK_SECONDS
/** The mouse or the key that says Finish can be heard just before it. A word that short would have been cut off anyway. */
const CLICK = 0.1 / BLOCK_SECONDS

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

interface Guess {
  text: Promise<string>
  /** It heard this many blocks of the open piece. */
  blocks: number
  /** Null once it's written. */
  running: Clip | null
  /** Its pause was a real one, not a soft voice. */
  paused: boolean
}

const firstWord = (text: string): string => /^[A-Za-z']*/.exec(text)![0]

/** While `ahead` says no nothing is guessed: a piece is transcribed once it's finished. */
export function makePieces(transcribe: (blocks: readonly Float32Array[]) => Clip, { ahead = () => true, cutEarly = CUT_EARLY }: { ahead?: () => boolean; cutEarly?: boolean } = {}): Pieces {
  const minVoice = MIN_VOICE[cutEarly ? 'early' : 'late']
  const texts: Promise<string>[] = []
  /** The open piece. */
  let sound: Float32Array[] = []
  let loudness: number[] = []
  /** Its first word as it was written in context, when the piece starts inside a sentence. */
  let opening = ''
  let guess: Guess | null = null
  /** What the open piece's earlier guesses wrote. */
  let earlier: { said: string; blocks: number }[] = []

  const voiceIn = (from: number, to: number): number => loudness.slice(from, to).filter(l => l >= SILENCE).length
  /** The room is what was heard before `from`, so a soft word is never its own measure. The pause just before counts by itself: in all the talk its quiet may not show. */
  const hushed = (from: number, to: number): boolean => {
    const hush = Math.min(hushOf(loudness.slice(0, from)), hushOf(loudness.slice(Math.max(0, from - GUESS_PAUSE), from)))
    return loudness.slice(from, to).every(l => l < hush)
  }
  /** Nobody spoke since the guess, not even softly, so it has every word of the first `to` blocks. */
  const guessed = (to: number): boolean => guess !== null && hushed(guess.blocks, to)
  const cutOff = (blocks: number) => {
    sound = sound.slice(blocks)
    loudness = loudness.slice(blocks)
  }
  const clear = () => { guess = null; earlier = []; opening = '' }
  /** The model starts a piece with a capital, wherever in the sentence it was cut. */
  const inContext = (text: string, word: string): string => (firstWord(text).toLowerCase() === word.toLowerCase() ? word + text.slice(word.length) : text)
  const write = (blocks: number): { clip: Clip; text: Promise<string> } => {
    const clip = transcribe(sound.slice(0, blocks))
    const word = opening
    const text = clip.text.then(t => inContext(t, word))
    text.catch(() => {}) // Whoever needs it hears why it failed.
    return { clip, text }
  }

  /** The open piece ends after `blocks`. Nothing said after `until` counts. */
  const finish = (blocks: number, until: number) => {
    let to = blocks
    if (guess && guessed(until)) {
      texts.push(guess.text)
      to = Math.max(blocks, guess.blocks - Math.floor(GUESS_PAUSE / 2))
    } else {
      guess?.running?.cancel()
      if (blocks >= MIN_PIECE && voiceIn(0, blocks) > 0) texts.push(write(blocks).text)
    }
    cutOff(to)
    clear()
  }
  /** `g` heard past the earlier pauses. Cuts after the last one its words still agree on. */
  const settle = (g: Guess, text: string) => {
    for (const { said, blocks } of earlier.toReversed()) {
      const split = splitAfter(text, said)
      if (!split || voiceIn(0, blocks) < (split.sentence ? minVoice.sentence : minVoice.clause)) continue
      texts.push(Promise.resolve(split.head))
      // The next piece starts inside the pause, so a soft first sound isn't lost.
      const cut = blocks - Math.floor(GUESS_PAUSE / 2)
      cutOff(cut)
      opening = split.sentence ? '' : firstWord(split.tail)
      guess = { text: Promise.resolve(split.tail), blocks: g.blocks - cut, running: null, paused: g.paused }
      earlier = g.paused ? [{ said: split.tail, blocks: g.blocks - cut }] : []
      return
    }
    if (g.paused) earlier.push({ said: text, blocks: g.blocks })
  }
  const guessDue = (): boolean => {
    const now = loudness.length
    // One at a time. The one that's running may still settle its part, which leaves less for the next.
    if (!ahead() || guess?.running || now < MIN_PIECE || voiceIn(0, now) === 0 || quietAtEnd(loudness) < GUESS_PAUSE || guessed(now)) return false
    // A breath or a soft word in the pause that was guessed already: again only once that's over.
    return !guess || voiceIn(guess.blocks, now) > 0 || hushed(now - GUESS_PAUSE, now)
  }
  const guessNow = () => {
    const { clip, text } = write(sound.length)
    const g: Guess = { text, blocks: sound.length, running: clip, paused: hushed(sound.length - GUESS_PAUSE, sound.length) }
    guess = g
    text.then(t => {
      g.running = null
      if (guess === g) settle(g, t)
    }, () => { g.running = null })
  }

  return {
    hear(block, loud) {
      sound.push(block)
      loudness.push(loud)
      const cut = cutAt(loudness)
      if (cut > 0) finish(cut, loudness.length)
      else if (guessDue()) guessNow()
    },
    end() {
      finish(sound.length, sound.length - CLICK)
      return texts
    },
    drop() {
      guess?.running?.cancel()
      cutOff(sound.length)
      clear()
    },
  }
}
