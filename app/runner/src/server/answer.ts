// The root API's answers: JSON bodies, run refusals, and the request body read under the start's size cap.
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  RUN_REFUSAL_STATUS,
  RUN_START_MAX_BYTES,
  type BootMarks,
  type ErrorBody,
  type Health,
  type ProtocolInfo,
  type RunAdmission,
  type RunRefusal,
  type RunStatus,
} from '../../../shared/protocol/index.ts'
import type { SpareAnswer } from '../../../shared/protocol/spare.ts'

export function refuse(res: ServerResponse, code: RunRefusal['error']) {
  json(res, RUN_REFUSAL_STATUS[code], { error: code } satisfies RunRefusal)
}

export function json(res: ServerResponse, status: number, body: ErrorBody | ProtocolInfo | Health | BootMarks | RunAdmission | RunRefusal | RunStatus | SpareAnswer | { ok: true }) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}

export async function readJson(req: IncomingMessage): Promise<{ ok: true; value: unknown } | { ok: false; error: string }> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length
    if (size > RUN_START_MAX_BYTES) return { ok: false, error: 'body too large' }
    chunks.push(c)
  }
  try {
    return { ok: true, value: JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  } catch {
    return { ok: false, error: 'body is not JSON' }
  }
}
