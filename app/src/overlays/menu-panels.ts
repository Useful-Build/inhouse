// What the bell and the account row open to (MenuPanels.tsx), outside Today's first load: App asks for it as it starts.
import { chunk } from '../lib/lazy-route'

export const menuPanels = chunk(() => import('./MenuPanels'))
