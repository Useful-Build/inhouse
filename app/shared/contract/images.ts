// The pictures an image model makes in a turn (the `make_image` and `remove_background` tools), as the chat shows them: a
// place per picture asked for, which its file or the reason there is none fills.
import { z } from 'zod'

/** The most pictures one call makes. */
export const CALL_IMAGES_MAX = 10
const Place = z.number().int().min(1).max(CALL_IMAGES_MAX)
const Pixels = z.number().int().min(1).max(100_000)

/** On a picture's file: the call that made it, its place among the call's, the model's name and its size in pixels. */
export const MadeImageSchema = z.object({ call: z.string().min(1).max(100), n: Place, model: z.string().min(1).max(80), width: Pixels.optional(), height: Pixels.optional() })
export type MadeImage = z.infer<typeof MadeImageSchema>

/**
 * Why a picture isn't there: the model refused it by its policy, couldn't take the request, took too long, failed or was
 * full; image making isn't set up; a model's own key was refused; its file couldn't be kept; the turn stopped.
 */
export const IMAGE_NOT_MADE = ['policy', 'rejected', 'late', 'service', 'busy', 'setup', 'key', 'unsaved', 'stopped'] as const
export type ImageNotMade = (typeof IMAGE_NOT_MADE)[number]

/**
 * Why the provider turns down every picture, whatever was asked: no credits left, a login it didn't accept, or an account
 * that isn't allowed to. Only ever one of these words, never what the provider wrote.
 */
export const IMAGE_REFUSALS = ['credits', 'login', 'access'] as const
export const ImageRefusalSchema = z.enum(IMAGE_REFUSALS)
export type ImageRefusal = z.infer<typeof ImageRefusalSchema>

/** One call's pictures as they stand: how many it makes, their shape (a width and height to scale), and those that won't come. */
export const CallImagesSchema = z.object({
  call: z.string().min(1).max(100), count: Place, width: Pixels, height: Pixels,
  /** `name`: what the tool's answer calls it too, so a Retry that says it means this call's picture and no other's. */
  notMade: z.array(z.object({ n: Place, name: z.string().min(1).max(100), why: z.enum(IMAGE_NOT_MADE) })).max(CALL_IMAGES_MAX),
  /**
   * The agent made them as material for a file of the same answer (a page, a PDF, a deck), as its call said: the chat
   * holds no place for them and draws none, since the file is what the person asked for. Absent: they are the answer's own.
   */
  forFile: z.literal(true).optional(),
})
export type CallImages = z.infer<typeof CallImagesSchema>
