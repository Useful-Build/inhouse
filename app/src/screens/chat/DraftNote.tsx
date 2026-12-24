// Over New Task's composer: the words left there came back, the files added with them didn't.
import { Icon } from '../../ui'
import { useUi } from '../../state/store'
import { lostText } from './notes'

/** Always mounted, so a screen reader hears it as the words come back. `row`: the look of the notices beside it. */
export function DraftNote({ row }: { row: string }) {
  const lost = useUi(s => s.draftLostFiles)
  return (
    <div role="status" data-draft-lost={lost || undefined}>
      {lost && <div className={`mb-2 ${row}`}><Icon name="info" size={16} className="flex-none" /><span className="min-w-0 flex-1">{lostText({ lostFiles: true })}</span></div>}
    </div>
  )
}
