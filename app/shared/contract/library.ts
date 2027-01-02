// The Library: every file the agent made or the team shared.
import { z } from 'zod'
import { DurationMsSchema, InstantSchema, PairSchema } from './common.ts'

export const LibraryKindSchema = z.enum(['images', 'documents', 'code', 'media', 'other'])
export type LibraryKind = z.infer<typeof LibraryKindSchema>

export const LibraryPlaceSchema = z.object({ id: z.string(), name: z.string(), icon: z.string() })
export type LibraryPlace = z.infer<typeof LibraryPlaceSchema>

/** A first page for documents Inhouse agent made: a small structured document the Library draws, not a real PDF render. */
export const DocPreviewSchema = z.object({
  tag: z.string(),
  title: z.string(),
  meta: z.array(PairSchema),
  table: z.object({ head: z.array(z.string()), rows: z.array(z.array(z.string())), total: z.union([z.string(), z.array(z.string())]).optional() }).optional(),
  note: z.string().optional(),
})
export type DocPreview = z.infer<typeof DocPreviewSchema>

/** Where a file came from. Opening it goes to that chat, the Routines page or that approval. Uploads have no link. */
export const LibraryLinkSchema = z.discriminatedUnion('to', [
  z.object({ to: z.literal('chat'), id: z.string() }),
  z.object({ to: z.literal('approval'), id: z.string() }),
  z.object({ to: z.literal('routines') }),
])
export type LibraryLink = z.infer<typeof LibraryLinkSchema>

export const LibraryFileSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** The badge: PDF, CSV, MD, XLSX, JSON, SQL, PY, PNG, JPG, M4A, MP4, ZIP, ICS. */
  type: z.string(),
  kind: LibraryKindSchema,
  /** A LibraryPlace id. */
  place: z.string(),
  /** Shown on the card: "Task: Stuck orders over 3 days", "Routine: Morning check", "Uploaded by Priya Shah". */
  from: z.string(),
  link: LibraryLinkSchema.optional(),
  /** The routine whose run made the file, by its name now. Absent: a file no routine made, or one whose routine isn't known. */
  routineName: z.string().optional(),
  by: z.string(),
  /** True when the agent made the file, false when a person uploaded it. Decides "Made by" or "Uploaded by". */
  madeByAgent: z.boolean(),
  size: z.string(),
  /** When it was made or uploaded: shown, and what the date sorts follow. */
  at: InstantSchema,
  /** A deleted file only: when it was deleted, which "Recently deleted" shows and sorts by in place of `at`. */
  deletedAt: InstantSchema.optional(),
  /** Images: the picture and its width/height ratio. Audio and video (`media`): the file to play. */
  src: z.string().optional(),
  /** Images: a small copy of `src` for a card or a row. Absent: they draw `src`. The viewer always opens `src`. */
  small: z.string().optional(),
  ratio: z.string().optional(),
  /** Images: the text a screen reader reads for the picture; empty when it only decorates the card. */
  alt: z.string().optional(),
  doc: DocPreviewSchema.optional(),
  table: z.object({ head: z.array(z.string()), rows: z.array(z.array(z.string())), total: z.string() }).optional(),
  /**
   * HTML pages: the address of the page to show in a sandboxed frame (PAGE_SANDBOX in shared/files/safe-markup.ts, never
   * `allow-same-origin`), under the preview's policy (PAGE_CSP): it runs its own script and makes no network calls.
   */
  frame: z.string().optional(),
  /**
   * A chart kept as a file (shared/chart-file.ts): `name` is then its title, and its text holds the chart's block. An app
   * that doesn't know this shows the Markdown file it is, by its `type` and `kind`.
   */
  chart: z.literal(true).optional(),
  /** Code and text files: the contents. */
  text: z.string().optional(),
  /** True when `text` is only the start of a longer file (the first 16 KB): the viewer says so and points to the download. */
  textCut: z.boolean().optional(),
  media: z.enum(['audio', 'video']).optional(),
  /** Audio and video: how long it plays. */
  durationMs: DurationMsSchema.optional(),
  poster: z.string().optional(),
  /** ZIP: what is inside. */
  entries: z.array(z.string()).optional(),
  /** Calendar files: the events. */
  lines: z.array(PairSchema).optional(),
  /** Whether the signed-in person may delete it. Absent means yes (the demo, and a server that doesn't say). */
  canDelete: z.boolean().optional(),
  /** Revision of this file (a delete or a restore bumps it): a write sends it back as `ifRev`. */
  rev: z.number().int().min(1),
})
export type LibraryFile = z.infer<typeof LibraryFileSchema>
