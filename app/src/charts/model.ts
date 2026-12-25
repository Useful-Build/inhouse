// What a chart draws: the one shape every chart component takes. The answer's chart block is read and checked before it
// gets here (labels, limits, numbers, colours), so a model that breaks a rule below is a bug upstream and throws.

export type ChartType = 'line' | 'area' | 'bar' | 'pie' | 'funnel'

export interface ChartSeries {
  name: string
  /** One value per x value; `null` is a gap (no point, no bar). */
  values: (number | null)[]
  /** Any CSS colour. It follows the series wherever it goes (the legend, a hidden neighbour), never its position. */
  color: string
  /** In a bar chart, drawn as a line over the bars on the same y-axis. Ignored by the other types. */
  as?: 'line'
}

export interface ChartModel {
  type: ChartType
  /**
   * The first column. `date` values are `YYYY-MM-DD` and `month` values `YYYY-MM`, read as calendar days (UTC), so the
   * axis says "Nov 17" wherever the reader is. Pie and funnel take one x value (the measure's name).
   */
  x: { kind: 'category' | 'date' | 'month'; values: string[] }
  /** Pie and funnel: one series per slice or stage, each with one value, in the order they're drawn. */
  series: ChartSeries[]
  stacked?: boolean
  /** Bars along the x-axis instead of up from it. Not with a line series: a line over sideways bars has no reading. */
  horizontal?: boolean
  /** Turns a value into its text: axis ticks, tooltips, labels. */
  format: (n: number) => string
}

/** The series drawn as bars in a bar chart, and as lines in one. */
export const isLineSeries = (model: ChartModel, s: ChartSeries): boolean => model.type === 'line' || (model.type === 'bar' && s.as === 'line')

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/
const MONTH = /^(\d{4})-(\d{2})$/

/** An x value of a date or month axis as epoch ms (UTC midnight). Throws on anything else. */
export function xTime(kind: 'date' | 'month', value: string): number {
  const m = (kind === 'date' ? DAY : MONTH).exec(value)
  if (!m) throw new Error(`Chart: "${value}" is not a ${kind === 'date' ? 'YYYY-MM-DD date' : 'YYYY-MM month'}.`)
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, m[3] ? Number(m[3]) : 1)
  if (Number.isNaN(ms)) throw new Error(`Chart: "${value}" is not a real ${kind}.`)
  return ms
}

/** Whether the days on a date axis fall in more than one year, so each says its own. */
export const spansYears = (kind: ChartModel['x']['kind'], values: string[]): boolean => kind === 'date' && new Set(values.map(v => v.slice(0, 4))).size > 1

/** Throws when the model's series don't line up with its x values, so a bad mapping never draws half a chart. */
export function checkModel(model: ChartModel): void {
  const n = model.x.values.length
  if (n === 0) throw new Error('Chart: no x values.')
  if (model.series.length === 0) throw new Error('Chart: no series.')
  for (const s of model.series) {
    if (s.values.length !== n) throw new Error(`Chart: series "${s.name}" has ${s.values.length} values for ${n} x values.`)
    for (const v of s.values) if (v !== null && !Number.isFinite(v)) throw new Error(`Chart: series "${s.name}" has a value that isn't a finite number.`)
  }
  if (model.type === 'bar' && model.horizontal && model.series.some(s => s.as === 'line')) throw new Error('Chart: a line series over horizontal bars.')
  if (model.type === 'bar' && model.series.every(s => s.as === 'line')) throw new Error('Chart: a bar chart with no bar series.')
  if ((model.type === 'pie' || model.type === 'funnel') && model.series.some(s => (s.values[0] ?? 0) < 0)) throw new Error(`Chart: a ${model.type} can't take a negative value.`)
}
