// What decides whether a label survived. Pure code, so each rule has a test.

/** One run of words the reader saw, and the colour they're printed on. */
export interface Seen { text: string; ground: readonly [number, number, number] }
/** One line of the label: `kept` when it was read back letter for letter; if not, the nearest thing that was read, or null for nothing like it. */
export interface LineRead { line: string; kept: boolean; nearest: string | null }
/** A label read back: its lines, and every other word in the picture, a second copy of a line included. */
export interface LabelRead { lines: LineRead[]; extra: string[] }

/** Letters and digits alone, in capitals: readers differ on spaces, case and small punctuation, and none of those is a label redrawn wrong. */
const plain = (s: string): string => s.normalize('NFKC').toUpperCase().replace(/[^\p{L}\p{N}]/gu, '')

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[b.length]!
}

/** Shorter than this, a stray word is as likely a mark or a shadow the reader took for letters. */
const EXTRA_LETTERS = 3

/** Looks for each line among whole words read next to each other, so "TOLVANNES" is not "TOLVANNE". */
export function readLabel(lines: readonly string[], seen: readonly Seen[]): LabelRead {
  const words = seen.flatMap(s => s.text.split(/\s+/)).map(text => ({ text, plain: plain(text) })).filter(w => w.plain !== '')
  const used = new Set<number>()
  const read = lines.map(line => {
    const want = plain(line)
    let best = { off: Infinity, from: 0, to: 0 }
    for (let from = 0; from < words.length; from++) {
      let got = ''
      for (let to = from; to < words.length && got.length < want.length * 1.5; to++) {
        got += words[to]!.plain
        const off = distance(want, got)
        if (off < best.off) best = { off, from, to }
      }
    }
    if (best.off > want.length / 2) return { line, kept: false, nearest: null }
    for (let i = best.from; i <= best.to; i++) used.add(i)
    return { line, kept: best.off === 0, nearest: words.slice(best.from, best.to + 1).map(w => w.text).join(' ') }
  })
  return { lines: read, extra: words.filter((w, i) => !used.has(i) && w.plain.length >= EXTRA_LETTERS).map(w => w.text) }
}

/** The colour the brand's name is printed on, or null when the name wasn't read. */
export const groundOf = (brand: string, seen: readonly Seen[]): Seen['ground'] | null => seen.find(s => plain(s.text).includes(plain(brand)))?.ground ?? null

function lab([r, g, b]: Seen['ground']): [number, number, number] {
  const [lr, lg, lb] = [r, g, b].map(v => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as [number, number, number]
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (t * 24389 / 27 + 16) / 116)
  const x = f((0.4124 * lr + 0.3576 * lg + 0.1805 * lb) / 0.95047)
  const y = f(0.2126 * lr + 0.7152 * lg + 0.0722 * lb)
  const z = f((0.0193 * lr + 0.1192 * lg + 0.9505 * lb) / 1.08883)
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)]
}
/** How far apart two colours look (CIE76): about 2 is just visible, 10 is plain at a glance. */
export function colourDrift(a: Seen['ground'], b: Seen['ground']): number {
  const [p, q] = [lab(a), lab(b)]
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
}

export const ASPECTS = ['words', 'logo', 'colours', 'shape'] as const
export type JudgedAspect = (typeof ASPECTS)[number]
export type Answer = 'same' | 'changed' | 'hidden'
export type Verdict = Readonly<Record<JudgedAspect, Answer>> & { why: string }

export interface Graded extends LabelRead {
  id: string
  /** For each product, how far its label's ground moved from its photo's; null when its name wasn't read. */
  drift: (number | null)[]
  /** The judge's two answers: the photo shown first, and the picture shown first. */
  verdicts: readonly [Verdict, Verdict]
  judgeUsd: number
}

/** The judge has to say `same` in both orders: one doubt is a difference someone could see. */
export const agreed = (g: Graded, aspect: JudgedAspect): boolean => g.verdicts.every(v => v[aspect] === 'same')
export const linesExact = (g: Graded): boolean => g.lines.every(l => l.kept)
/** Every line is there, and the judge saw no word added or changed: the reader finds the lines, and only the judge knows which other words are on the label. */
export const wordsKept = (g: Graded): boolean => linesExact(g) && g.verdicts.every(v => v.words !== 'changed')
/** The reader and the judge don't tell the same story about the words, so a person should look. */
export const wordsDisputed = (g: Graded): boolean => linesExact(g) !== agreed(g, 'words') || (g.extra.length > 0 && agreed(g, 'words'))
/** The label survived: its words, logo, colours and shape are all the same. */
export const survived = (g: Graded): boolean => wordsKept(g) && agreed(g, 'logo') && agreed(g, 'colours') && agreed(g, 'shape')
