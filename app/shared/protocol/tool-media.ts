// The media a connected tool's answer named, as the product parses it from the hub: a read's answer (egress/hub.ts) and
// an approved write's result (outbox/hub-call.ts). A leaf of its own: the outbox's parser can't import the save.
import { z } from 'zod'

/** The hub's `ConnectionMedia` (hub/registry/registry.ts), within its bounds (hub/index/schemas.ts). */
export const ToolMediaSchema = z.object({ hosts: z.array(z.string().max(253)).min(1).max(16), urls: z.array(z.string().max(4096)).min(1).max(32), cut: z.number().int().min(1).optional() })
/** The hub's `pictures` (hub/index/schemas.ts `PicturesSchema`): at most 4, each base64 of at most 3 MiB. */
export const ToolPicturesSchema = z.array(z.string().max(4_194_304)).min(1).max(4)
export type ToolMedia = { hosts: readonly string[]; urls: readonly string[]; cut?: number; pictures?: readonly string[] }

/** An answer's addresses and its inline pictures as one thing to save; undefined when it has neither. */
export function toolMediaOf(media: ToolMedia | undefined, pictures: readonly string[] | undefined): ToolMedia | undefined {
  return pictures === undefined ? media : { hosts: [], urls: [], ...media, pictures }
}
