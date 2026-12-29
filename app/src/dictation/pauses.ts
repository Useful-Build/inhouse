// Where to cut a recording that's still going, so each finished piece is transcribed while the person talks on and Finish
// only waits for the last one. The model hears a piece on its own, so a cut inside a sentence costs it the context: cut
// late, and in a real pause. Pure: it reads one loudness number per block of sound.

export const BLOCK_SECONDS = 0.02
/** Below this loudness (0 to 1, root mean square) a block is silence. */
export const SILENCE = 0.006
const MIN_PIECE = 12 / BLOCK_SECONDS
const MIN_PAUSE = 0.7 / BLOCK_SECONDS
/** With no pause by here the piece is cut at its quietest moment since `SEARCH_FROM`: the model takes 35 s at most. */
const MAX_PIECE = 30 / BLOCK_SECONDS
const SEARCH_FROM = 25 / BLOCK_SECONDS

/** Give it each block's loudness. It answers how many blocks to cut off the front as a finished piece, or 0 to go on. */
export function makePauses(): (loudness: number) => number {
  let piece: number[] = []
  let quiet = 0
  const cut = (at: number): number => {
    piece = piece.slice(at)
    quiet = 0
    for (let i = piece.length - 1; i >= 0 && piece[i]! < SILENCE; i--) quiet++
    return at
  }
  return loudness => {
    piece.push(loudness)
    quiet = loudness < SILENCE ? quiet + 1 : 0
    // Not a pause when the whole piece is silence: there's nothing in it to transcribe yet.
    if (piece.length >= MIN_PIECE && quiet >= MIN_PAUSE && quiet < piece.length) return cut(piece.length - Math.floor(quiet / 2))
    if (piece.length < MAX_PIECE) return 0
    let quietest = SEARCH_FROM
    for (let i = SEARCH_FROM; i < piece.length; i++) if (piece[i]! < piece[quietest]!) quietest = i
    return cut(quietest)
  }
}
