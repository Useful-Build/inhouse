// A panel view's read of its file: the download the press that opened the panel started (early-read.ts), else a new one.
// Apart from early-read.ts so that it stays free of the agent (see there).
import { agent } from '../../../agent'
import { takeEarly } from './early-read'

export const panelDownload = (fileId: string) => takeEarly(fileId) ?? agent.downloadFile(fileId)
