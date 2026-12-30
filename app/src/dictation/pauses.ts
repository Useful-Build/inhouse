// Where to cut a recording that's still going, when the model hasn't already ended a sentence there (pieces.ts). The model
// hears a piece on its own, so a cut inside a sentence costs it the context: cut late, and in a real pause. Pure: it reads
// one loudness number per block of sound.

export const BLOCK_SECONDS = 0.02
/** Below this loudness (0 to 1, root mean square) a block is silence. */
export const SILENCE = 0.006
const MIN_PIECE = 12 / BLOCK_SECONDS
const MIN_PAUSE = 0.7 / BLOCK_SECONDS
/** With no pause by here the piece is cut at its quietest moment since `SEARCH_FROM`: the model takes 35 s at most. */
const MAX_PIECE = 30 / BLOCK_SECONDS
const SEARCH_FROM = 25 / BLOCK_SECONDS

/** Quieter than this nobody can be heard speaking, in any room. */
const HUSH = 0.002

/**
 * Below this loudness surely nothing was said. `SILENCE` finds the pauses, but a soft voice drops under it for whole words.
 * This follows the room: twice its quietest moments. A room as loud as `SILENCE` gets no stricter line than that.
 */
export function hushOf(piece: readonly number[]): number {
  const quietest = piece.toSorted((a, b) => a - b)[Math.floor(piece.length / 20)] ?? 0
  return Math.min(SILENCE, Math.max(HUSH, 2 * quietest))
}

/** How many blocks of silence it ends in. */
export function quietAtEnd(piece: readonly number[]): number {
  let quiet = 0
  while (quiet < piece.length && piece[piece.length - 1 - quiet]! < SILENCE) quiet++
  return quiet
}

/** Ask it after each block, with the loudness of every block of the open piece. It answers how many to cut off the front, or 0 to go on. */
export function cutAt(piece: readonly number[]): number {
  if (piece.length < MIN_PIECE) return 0
  const quiet = quietAtEnd(piece)
  // Not a pause when the whole piece is silence: there's nothing in it to transcribe yet.
  if (quiet >= MIN_PAUSE && quiet < piece.length) return piece.length - Math.floor(quiet / 2)
  if (piece.length < MAX_PIECE) return 0
  let quietest = SEARCH_FROM
  for (let i = SEARCH_FROM; i < piece.length; i++) if (piece[i]! < piece[quietest]!) quietest = i
  return quietest
}
