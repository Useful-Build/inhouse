// Route 195, `GET /api/dictation/model/:file`: one file of the speech model that dictation runs in the browser, whole or
// one byte range of it, so a download that broke off carries on where it stopped (`fileResponse`). Our own server and
// not the model's publisher, so nobody else learns who sets up dictation, and the page's CSP keeps `connect-src 'self'`.
import { DICTATION_MODEL_FILES, isModelFile } from '../../shared/dictation/model.ts'
import { storesOf, type ApiCtx } from '../db/handler-kit.ts'
import { fileResponse } from '../files-io/range.ts'
import { apiError } from '../http.ts'

export async function getDictationModelFile(c: ApiCtx): Promise<Response> {
  const name = c.params.file ?? ''
  if (!isModelFile(name)) return apiError('not_found')
  const { bytes, sha256 } = DICTATION_MODEL_FILES[name]
  const file = { size: bytes, sha256, contentType: 'application/octet-stream', disposition: `attachment; filename="${name}"` }
  const response = await fileResponse(c.request, file, range => storesOf(c).dictationModel.read(name, range))
  if (response) return response
  // The release's copy step didn't run for this account: an operator has to see it, and the person can try again later.
  console.error({ event: 'dictation_model_missing', requestId: c.requestId, file: name })
  return apiError('unavailable')
}
