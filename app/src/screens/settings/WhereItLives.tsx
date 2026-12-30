// Where a brand's data is kept and what sees it, as three columns.
import { cn } from '@/lib/utils'
import { Icon } from '../../ui'
import type { Row } from './content'
import { CARD, ROW_TEXT, ROW_TITLE } from './SettingRow'

export function WhereItLives({ rows }: { rows: readonly Row[] }) {
  return (
    <ul className={cn(CARD, 'm-0 grid list-none grid-cols-3 p-0')}>
      {rows.map(r => (
        <li key={r.title} data-setting={r.title} className="border-l border-divider px-5 pt-4.5 pb-4.75 first:border-l-0">
          <Icon name={r.icon!} size={20} className="mb-2.5 text-foreground-3" />
          <div className={ROW_TITLE}>{r.title}</div>
          <div className={ROW_TEXT}>{r.desc}</div>
        </li>
      ))}
    </ul>
  )
}
