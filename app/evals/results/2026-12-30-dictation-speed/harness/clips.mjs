// Which clips each part uses. They come from the two earlier runs (2026-12-29-dictation-bakeoff.md says how to fetch them).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const { rows } = JSON.parse(readFileSync(join(import.meta.dirname, '../../2026-12-29-dictation-on-device/clips.json'), 'utf8'))
export const REFERENCES = new Map(rows.map(r => [r.file, r]))
const real = name => `real/route-${name}.wav`

/** About 10 s of one person talking, pauses and all. 652's room is louder than the app's silence line, so it has no pauses. */
const TEN = ['earnings22-695', 'voxpopuli-841', 'earnings22-687', 'voxpopuli-835', 'earnings22-705', 'earnings22-652', 'voxpopuli-834', 'earnings22-663', 'earnings22-675', 'voxpopuli-817', 'earnings22-684', 'voxpopuli-845'].map(real)
/** Three of them in a row, 0.6 s apart: about 29 s. */
const THIRTY = [[0, 3, 7], [8, 1, 4], [6, 2, 9], [10, 11, 0], [1, 8, 3], [4, 6, 7]].map(list => list.map(i => TEN[i]))
const LAGS = [0.3, 0.6, 1]

export const STAGES = [
  { name: '3 s', files: THIRTY[0], gap: 0.6, seconds: 3 },
  { name: '10 s', files: THIRTY[0], gap: 0.6, seconds: 10 },
  { name: '30 s', files: THIRTY[0], gap: 0.6, seconds: 30 },
]

/** A page load each round: a cold dictation, then warm ones. `lag` is how long after the last word Stop is pressed. */
export const LIVE = [0, 1, 2].flatMap(round => [
  round === 2 ? { name: '3 s', kind: '3 s', files: ['aura/luna-order-1.wav'], gap: 0, lag: 0.6 } : { name: TEN[9 + round], kind: '10 s', files: [TEN[9 + round]], gap: 0, lag: 0.6 },
  ...LAGS.map((lag, i) => ({ name: TEN[round * 3 + i], kind: '10 s', files: [TEN[round * 3 + i]], gap: 0, lag })),
  ...[0, 1].map(i => ({ name: `30 s ${round * 2 + i + 1}`, kind: '30 s', files: THIRTY[round * 2 + i], gap: 0.6, lag: LAGS[(round * 2 + i) % 3] })),
].map(clip => ({ ...clip, round })))

export const ONE_THREAD = [TEN[9], TEN[0], TEN[1], TEN[2]].map((file, i) => ({ name: file, kind: '10 s', files: [file], gap: 0, lag: LAGS[(i + 2) % 3] }))

export const SHORT = rows.map(r => ({ name: r.file, files: [r.file], gap: 0 }))

/** The real clips of one set in a row, 0.8 s apart, up to 34 s: long enough to be cut, short enough for the model to hear whole. */
export const LONG = ['ami', 'earnings22', 'voxpopuli'].flatMap(set => {
  const out = []
  let files = []
  let seconds = 0
  for (const r of rows.filter(r => r.set === set)) {
    if (seconds + r.seconds + 0.8 > 34) { out.push(files); files = []; seconds = 0 }
    files.push(r.file)
    seconds += r.seconds + 0.8
  }
  return out.filter(files => files.length > 1).map((files, i) => ({ name: `long ${set} ${i + 1}`, files, gap: 0.8 }))
})
