// A chart kept as a file: a Markdown file that holds the chart's own block as its report wrote it, named
// "<title>.chart.md". An app from before chart files lists it, opens it and downloads it as the Markdown it is, and the
// name alone says it's a chart, so a list never reads the bytes to know.
import { CHART_FENCE_WORDS, FENCED } from './chart-fence.ts'

export const CHART_FILE_TYPE = 'text/markdown'
const ENDING = '.chart.md'

export const chartFileName = (title: string): string => `${title}${ENDING}`

/** The title a chart file goes by, or null for any other file. */
export function chartFileTitle(name: string, contentType: string): string | null {
  return contentType === CHART_FILE_TYPE && name.endsWith(ENDING) && name.length > ENDING.length ? name.slice(0, -ENDING.length) : null
}

/** A chart's title without the characters a file's name can't hold, or "" when nothing is left of it. */
export function titleForFile(title: string | undefined): string {
  const plain = (title ?? '').replace(/[\p{Cc}\p{Bidi_Control}\\/:*?"<>|]/gu, ' ').replace(/\s+/g, ' ').replace(/^[\s.]+/, '')
  return [...plain].slice(0, 100).join('').trim()
}

export interface FencedChart {
  /** The whole block, its fence included. */
  block: string
  /** The fence's word, in small letters: "chart", or a type's own ("bar"). */
  word: string
  source: string
}

/** The chart blocks in a text, in order, whether or not each can be read. */
export const chartsIn = (text: string): FencedChart[] =>
  [...text.matchAll(FENCED)].map(m => ({ block: m[0], word: m[2]!.toLowerCase(), source: m[3]! })).filter(c => CHART_FENCE_WORDS.has(c.word))
