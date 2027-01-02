// What an answer's renderer needs to know about chart blocks before the reader loads: which fence words open one, and
// the longest a header line's text may be (a still-open block's title shows while it streams). Kept apart from the
// reader (chart-block.ts, which re-exports all of it) so seeing a chart fence never loads the parser.

export const CHART_TYPES = ['line', 'area', 'bar', 'pie', 'funnel'] as const
export type ChartType = (typeof CHART_TYPES)[number]

/** Type words accepted besides `CHART_TYPES`, each mapping to its type. */
export const CHART_TYPE_ALIASES = {
  column: 'bar',
  donut: 'pie',
  doughnut: 'pie',
  spline: 'line',
} as const satisfies Record<string, ChartType>

/** The fence words an answer's chart block may open with: `chart`, or its type word itself (```` ```bar ````). */
export const CHART_FENCE_WORDS: ReadonlySet<string> = new Set(['chart', ...CHART_TYPES, ...Object.keys(CHART_TYPE_ALIASES)])

/**
 * The fenced blocks of an answer's text: the fence's marks, its word and its source, for a reader that isn't the app's
 * own renderer. A chart's has a word of `CHART_FENCE_WORDS`.
 */
export const FENCED = /^(`{3,}|~{3,})[ \t]*([a-z]+)[^\n]*\n([\s\S]*?)^\1[ \t]*$/gim

/** Title, subtitle and source line: a title states the finding, so it gets a sentence's room, not a label's. */
export const CHART_MAX_TEXT_LENGTH = 200
