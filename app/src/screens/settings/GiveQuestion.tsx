// The one question before a change that gives something rather than taking it away (marking a
// channel for alerts gives the agent a standing permission): `Confirm` (ui/fields.tsx) with its action drawn as a
// normal one, not in the destructive colour (DESIGN.md).
import type { ReactNode } from 'react'
import { Confirm } from '../../ui/fields'

export function GiveQuestion({ title, children, action, onCancel, onConfirm }: { title: string; children: ReactNode; action: string; onCancel: () => void; onConfirm: () => void }) {
  return <Confirm label={title} title={title} action={action} tone="primary" onCancel={onCancel} onConfirm={onConfirm}>{children}</Confirm>
}
