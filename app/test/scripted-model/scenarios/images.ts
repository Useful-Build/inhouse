// The scripted image turn, for e2e/api/make-image.spec.ts. Turn 0 writes a picture to `outputs/`; turn 1 makes two pictures
// from it by that path, so the runner has to send it before the call; turn 2 cuts one out; turn 3 reads all three in
// `inputs/` with Bash, so they must be in the work folder when the tools' answers come back; turn 4 says so. The second one
// draws two pictures, makes two more and names one of each as its results, the made one first;
// asked again in the same chat, it names the drawn one once more, and is told that's the first answer's.
import type { MessagesRequest, Scenario } from '../index.ts'
import { isMainLoop, resultBlock, resultIs, resultText } from './leak-check.ts'

export const MAKE_IMAGE_SCENARIO = 'make-image'
export const MAKE_IMAGE_DONE = 'Here are the two mugs, and a cut-out of the first.'
export const SHOW_IMAGES_SCENARIO = 'show-images'
export const SHOW_IMAGES_DONE = 'Here are the mug and the sketch.'
export const SHOW_AGAIN_DONE = 'The sketch is in my last answer.'
const ID = { draw: 'toolu_scripted_img_draw', make: 'toolu_scripted_img_make', cut: 'toolu_scripted_img_cut', look: 'toolu_scripted_img_look', show: 'toolu_scripted_img_show', again: 'toolu_scripted_img_again' } as const
/** A white PNG of 256 by 256, the smallest picture FLUX takes. */
const SKETCH = 'iVBORw0KGgoAAAANSUhEUgAAAQAAAAEAAQAAAAB0CZXLAAAAM0lEQVR42u3KoQEAAAwCIP9/Wk9YXYBMeoggCIIgCIIgCIIgCIIgCIIgCIIgCIIgCMLvMPPS4dI8z/G7AAAAAElFTkSuQmCC'

const firstMade = (r: MessagesRequest): string => {
  const id = resultText(resultBlock(r, ID.make) ?? {}).match(/f_[A-Za-z0-9_-]{22}/)?.[0]
  if (id === undefined) throw new Error('make_image named no file')
  return id
}

export const IMAGE_SCENARIOS: Record<string, Scenario> = {
  [MAKE_IMAGE_SCENARIO]: {
    turns: [
      { content: [{ type: 'tool_use', id: ID.draw, name: 'Bash', input: { command: `echo ${SKETCH} | base64 -d > outputs/sketch.png`, description: 'Draw a sketch' } }], expect: isMainLoop },
      {
        content: [{ type: 'tool_use', id: ID.make, name: 'mcp__inhouse__make_image', input: { prompt: 'The mug of image 1 on a linen cloth', count: 2, references: ['outputs/sketch.png'], aspect: '4:5' } }],
        expect: resultIs(ID.draw, false),
      },
      {
        content: [],
        contentFor: r => [{ type: 'tool_use', id: ID.cut, name: 'mcp__inhouse__remove_background', input: { images: [firstMade(r)] } }],
        expect: resultIs(ID.make, false, 'Made 2 pictures with FLUX 3.1.'),
      },
      {
        content: [{ type: 'tool_use', id: ID.look, name: 'Bash', input: { command: 'ls inputs/*.png | wc -l', description: 'Look at the pictures' } }],
        expect: resultIs(ID.cut, false, 'Cut out 1 picture with Recraft Remove Background.'),
      },
      { content: [{ type: 'text', text: MAKE_IMAGE_DONE }], expect: resultIs(ID.look, false, '3') },
    ],
  },
  [SHOW_IMAGES_SCENARIO]: {
    turns: [
      { content: [{ type: 'tool_use', id: ID.draw, name: 'Bash', input: { command: `echo ${SKETCH} | base64 -d > outputs/sketch.png`, description: 'Draw a sketch' } }], expect: isMainLoop },
      { content: [{ type: 'tool_use', id: ID.make, name: 'mcp__inhouse__make_image', input: { prompt: 'A mug on a linen cloth', count: 2, aspect: '4:5' } }], expect: resultIs(ID.draw, false) },
      {
        content: [],
        contentFor: r => [{ type: 'tool_use', id: ID.show, name: 'mcp__inhouse__show_images', input: { images: [firstMade(r), 'outputs/sketch.png'] } }],
        expect: resultIs(ID.make, false, 'Made 2 pictures with FLUX 3.1.'),
      },
      { content: [{ type: 'text', text: SHOW_IMAGES_DONE }], expect: resultIs(ID.show, false, 'The person sees these 2 pictures, in this order, as your results. The other one is kept as a draft') },
      { content: [{ type: 'tool_use', id: ID.again, name: 'mcp__inhouse__show_images', input: { images: ['outputs/sketch.png'] } }], expect: isMainLoop },
      { content: [{ type: 'text', text: SHOW_AGAIN_DONE }], expect: resultIs(ID.again, true, '"outputs/sketch.png" is from an earlier answer') },
    ],
  },
}
