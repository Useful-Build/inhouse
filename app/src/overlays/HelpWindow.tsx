// Help and guides, opened from the account menu. One guide open at a time, on the Radix accordion.
import { SUPPORT_LINE } from '../../shared/support-contact'
import { useAgentData, useUi } from '../state/store'
import { Accordion } from '@/components/ui/accordion'
import { Guide, Window, WindowHeader } from '../ui'

export function HelpWindow() {
  const open = useUi(s => s.pop === 'help')
  const { help } = useAgentData()
  if (!open) return null
  const close = () => useUi.getState().patch({ pop: null })

  return (
    <Window onClose={close} label="Help and guides" size="md">
      <WindowHeader title="Help and guides" onClose={close} />
      <div className="flex-1 overflow-auto px-5.5 pt-1 pb-5.5">
        <Accordion type="single" collapsible className="rounded-2xl border border-border bg-card px-4">
          {help.map(g => <Guide key={g.title} title={g.title} icon={g.icon}>{g.text}</Guide>)}
        </Accordion>
        <p data-support-line className="mt-4 text-sm text-pretty text-muted-foreground">{"Can't find it? "}{SUPPORT_LINE}</p>
      </div>
    </Window>
  )
}
