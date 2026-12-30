// What Settings > Models says about the image models: names, makers, what each is for and what a picture costs. Facts to
// read, apart from the server's own list (server/model/image-models.ts, whose test compares the two), so the screen
// carries none of the request code.

export interface ImageModelFact {
  id: string
  name: string
  maker: string
  use: string
  /** For one picture at the size and quality the agent asks for unless the job needs more. */
  price: string
  isDefault: boolean
}

export const IMAGE_MODEL_FACTS: readonly ImageModelFact[] = [
  { id: 'meta/muse-image-2.0', name: 'Muse Image 2.0', maker: 'Meta', use: 'A second look at product scenes and photos.', price: '$0.01', isDefault: false },
  { id: 'black-forest-labs/flux-3.1-image', name: 'FLUX 3.1', maker: 'Black Forest Labs', use: 'Everyday product scenes, and edits that keep your product as it is.', price: 'from $0.015', isDefault: true },
  { id: 'openai/gpt-image-2.6-flare', name: 'GPT Image 2.6 Flare', maker: 'OpenAI', use: 'Lots of text, or a see-through background.', price: 'about $0.02', isDefault: false },
  { id: 'google/nano-banana-3', name: 'Nano Banana 3', maker: 'Google', use: 'Hard edits and scenes with many products.', price: 'about $0.04', isDefault: false },
]

export const CUTOUT_FACTS = { name: 'Recraft', price: '$0.01' } as const

/** The most pictures a brand's agent makes in a day, cut-outs included. */
export const IMAGES_A_DAY = 200
