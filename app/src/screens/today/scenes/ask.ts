// A question a scene puts in the composer, focused, for the person to edit and send (never sent at once).
import { useUi } from '../../../state/store'

export const askInComposer = (question: string): void => useUi.getState().setComposerText(question, { focus: true })
