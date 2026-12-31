// A panel view's read of its file: the download the press that opened the panel started (early-read.ts), else a new one,
// each ending at the panel's deadline. Apart from early-read.ts so that it stays free of the agent (see there).
import { agent } from '../../../agent'
import { takeEarly, withDeadline } from './early-read'

/** Where a panel view's file comes from: a chat's saved file (route 41) or a Library file (route 64). */
export type PanelSource = 'chat' | 'library'

/**
 * A Library file's bytes, from its own download route (a Library upload has no chat file). Read through the agent, so a
 * lapsed sign-in shows as one and its login page is never read as the file.
 */
async function readLibraryFile(fileId: string): Promise<{ blob: Blob; name: string | null }> {
  const { blob } = await agent.downloadFile(fileId, { library: true })
  return { blob, name: null }
}

export const panelDownload = (fileId: string, source: PanelSource = 'chat'): Promise<{ blob: Blob; name: string | null }> =>
  source === 'library' ? withDeadline(readLibraryFile(fileId)) : takeEarly(fileId) ?? withDeadline(agent.downloadFile(fileId))
