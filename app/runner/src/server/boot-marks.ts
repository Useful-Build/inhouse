// `GET /boot`'s answer (`BootMarks`, `SPEED_VERSION`): how the container's own start went, from the entrypoint on.
import type { BootMarks } from '../../../shared/protocol/index.ts'

/**
 * The container's start from the entrypoint's stamps (image/bin/entrypoint.sh: `INHOUSE_BOOT_AT_MS` when it began,
 * `INHOUSE_BOOT_CA_MS` when the certificate step ended, both wall-clock ms). A missing or unreadable stamp (a run outside
 * the image) leaves its steps null.
 */
export function bootMarks(env: NodeJS.ProcessEnv, codeRan: number, listened: number | null): BootMarks {
  const stamp = (name: string) => (/^[0-9]{1,16}$/.test(env[name] ?? '') ? Number(env[name]) : null)
  const span = (from: number | null, to: number | null) => (from === null || to === null ? null : Math.max(0, to - from))
  const at = stamp('INHOUSE_BOOT_AT_MS')
  const ca = stamp('INHOUSE_BOOT_CA_MS')
  return { ca_wait_ms: span(at, ca), node_start_ms: span(ca, codeRan), listen_ms: span(codeRan, listened) }
}
