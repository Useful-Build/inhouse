// A card or a viewer whose file can't be read looks the same whether the file is broken or the sign-in ended: the browser
// reads these by their address, and a sign-in page is just an answer that isn't the file. So it asks the client, which
// knows an ended sign-in and then shows the signed-out screen.
import { agent } from '../../agent'
import { AgentError } from '../../agent/types'

/** Asks about a file whose preview failed. The preview already says it failed, so any other answer changes nothing. */
export function checkRead(fileId: string): void {
  agent.checkLibraryFile(fileId).catch((e: unknown) => {
    if (!(e instanceof AgentError)) console.error('Inhouse: could not check a Library file.', e)
  })
}
