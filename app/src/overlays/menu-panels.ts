// What the bell and the account row open to (MenuPanels.tsx), outside Today's first load: App reads it ahead at idle.
import { chunk } from '../lib/lazy-route'

export const menuPanels = chunk(() => import('./MenuPanels'))
