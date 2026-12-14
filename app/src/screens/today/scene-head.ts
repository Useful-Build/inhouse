// The status row's first item in each Today scene (the page with no finding cards): an amber notice with its fix when the
// check failed or can't read the store, else the quiet day's line saying when it was checked. The scenes may say more.
import type { CheckLine, TodayKind } from '../../state/today'
import type { HeaderStatus } from './TodayHeader'

export function sceneStatus(i: { kind: Exclude<TodayKind, 'cards'>; line: CheckLine | null; sub: string | null; onFix: (fix: NonNullable<CheckLine['fix']>) => void }): HeaderStatus | null {
  const { line } = i
  if (line?.amber && i.kind !== 'setup' && i.kind !== 'loading' && i.kind !== 'error') {
    const fix = line.fix
    return { kind: 'notice', text: line.text, fix: fix ? { label: fix.label, onClick: () => i.onFix(fix) } : null }
  }
  return i.sub ? { kind: 'line', text: i.sub, tone: 'brand', sub: true } : null
}
