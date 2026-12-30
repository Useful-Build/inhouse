// Turns a recording into text while the person still talks, so that less is left to do when they press Finish. At every
// short pause the open piece is transcribed as if they had stopped there: a guess. If they did stop, that's the text. If
// they talk on, the next guess hears past that pause, and says whether the words before it stand. Where they do, the piece
// is cut, and the next one starts after it. No browser in it: it gets blocks of sound, and something that transcribes them.
import { splitAfter } from '../../shared/dictation/clean.ts'
import { BLOCK_SECONDS, cutAt, quietAtEnd, SILENCE } from './pauses.ts'

/** A pause this long may be the end: the words are guessed from here. */
const GUESS_PAUSE = 0.2 / BLOCK_SECONDS
/** The voice a piece needs before it's cut after a sentence, so the model hears more than a word or two of it. */
const MIN_SENTENCE = 2 / BLOCK_SECONDS
/** The same inside a sentence. The next piece misses its start, so only a long one is worth cutting. */
const MIN_CLAUSE = 5 / BLOCK_SECONDS
/** Less voice than this is a click or a key press, not a word. */
const MIN_WORD = 0.08 / BLOCK_SECONDS
/** A piece shorter than this isn't one either. */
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

interface Guess {
  text: Promise<string>
  /** It heard this many blocks of the open piece. */
  blocks: number
  /** Null once it's written. */
  running: Clip | null
}

const firstWord = (text: string): string => /^[A-Za-z']*/.exec(text)![0]

export function makePieces(transcribe: (blocks: readonly Float32Array[]) => Clip): Pieces {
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
  /** Nobody spoke since the guess, so it has every word of the open piece. */
  const guessed = (): boolean => guess !== null && voiceIn(guess.blocks, loudness.length) < MIN_WORD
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

  /** The open piece ends after `blocks`. */
  const finish = (blocks: number) => {
    let to = blocks
    if (guess && guessed()) {
      texts.push(guess.text)
      to = Math.max(blocks, guess.blocks - Math.floor(GUESS_PAUSE / 2))
    } else {
      guess?.running?.cancel()
      if (blocks >= MIN_PIECE && voiceIn(0, blocks) >= MIN_WORD) texts.push(write(blocks).text)
    }
    cutOff(to)
    clear()
  }
  /** `g` heard past the earlier pauses. Cuts after the last one its words still agree on. */
  const settle = (g: Guess, text: string) => {
    for (const { said, blocks } of earlier.toReversed()) {
      const split = splitAfter(text, said)
      if (!split || voiceIn(0, blocks) < (split.sentence ? MIN_SENTENCE : MIN_CLAUSE)) continue
      texts.push(Promise.resolve(split.head))
      // The next piece starts inside the pause, so a soft first sound isn't lost.
      const cut = blocks - Math.floor(GUESS_PAUSE / 2)
      cutOff(cut)
      opening = split.sentence ? '' : firstWord(split.tail)
      guess = { text: Promise.resolve(split.tail), blocks: g.blocks - cut, running: null }
      earlier = [{ said: split.tail, blocks: g.blocks - cut }]
      return
    }
    earlier.push({ said: text, blocks: g.blocks })
  }
  const guessNow = () => {
    const { clip, text } = write(sound.length)
    const g: Guess = { text, blocks: sound.length, running: clip }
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
      if (cut > 0) finish(cut)
      // One guess at a time. The one that's running may still settle its part, which leaves less for the next.
      else if (!guess?.running && sound.length >= MIN_PIECE && quietAtEnd(loudness) >= GUESS_PAUSE && voiceIn(0, loudness.length) >= MIN_WORD && !guessed()) guessNow()
    },
    end() {
      finish(sound.length)
      return texts
    },
    drop() {
      guess?.running?.cancel()
      cutOff(sound.length)
      clear()
    },
  }
}
