import { useUi } from '../../state/store'

const PHONE = { button: { size: 'lg', className: undefined }, field: 'default' } as const
const DESKTOP = { button: { size: 'default', className: 'rounded-lg' }, field: 'sm' } as const

/** A settings row's controls: 38px on a phone, where they're tapped, else 32px. `button` spreads onto a Button, with the fields' corners. */
export const useControlSize = () => useUi(s => s.phone) ? PHONE : DESKTOP
