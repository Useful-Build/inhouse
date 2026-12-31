// Copy text to the clipboard with a toast either way: `refused` is for text the person can't select where they are.
import { useUi } from '../../state/store'
import { plainSpaces } from '../../agent/clock'

export function copyText(text: string, done = 'Copied to clipboard', refused = "Couldn't copy. Select the text instead.") {
  const { showToast } = useUi.getState()
  const failed = () => showToast(refused, { icon: 'error' })
  if (!navigator.clipboard) { failed(); return }
  navigator.clipboard.writeText(plainSpaces(text)).then(() => showToast(done), e => { console.warn('Inhouse: could not copy.', e); failed() })
}
