import { useUi } from '../../state/store'

/** The size of a settings row's controls: 32px on a computer, 38px on a phone, where they're tapped. */
export const useControlSize = () =>
  useUi(s => s.phone) ? { button: 'lg', field: 'default' } as const : { button: 'default', field: 'sm' } as const
