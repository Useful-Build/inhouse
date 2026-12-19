// The Mermaid diagram types the chat draws. Each one is drawn by the demo's "one of each diagram type" answer
// (src/agent/mock-script.ts), which e2e/diagram-types.spec.ts checks in a real browser under the app's CSP. A type goes on
// these lists only once that test draws it; one that fails there comes off, so the prompt never names a type the chat
// can't draw.

/**
 * Mermaid chart types the prompt no longer names (numbers go in a chart block: shared/chart-block.ts). Answers written
 * before that still hold them, so the chat keeps drawing them and the draw test keeps proving it.
 */
export const LEGACY_CHART_DIAGRAM_TYPES = ['xychart-beta', 'pie', 'quadrantChart'] as const

/** Each type the system prompt names (server/prompt/system.ts CHARTS_LINE), as its diagram's first word, in that order. */
export const PROMPT_DIAGRAM_TYPES = [
  'flowchart', 'sequenceDiagram', 'stateDiagram-v2', 'erDiagram', 'gantt', 'timeline', 'journey',
] as const

/** Every type the draw test proves the chat draws: the old chart types, then the prompt's. */
export const DRAWN_DIAGRAM_TYPES = [...LEGACY_CHART_DIAGRAM_TYPES, ...PROMPT_DIAGRAM_TYPES] as const

export type DrawnDiagramType = (typeof DRAWN_DIAGRAM_TYPES)[number]

/**
 * The diagram frame's one script: Mermaid and the frame's own code, which build-support/diagram-frame.ts builds
 * into both builds. The drawing page is no address at all: src/screens/chat/markdown/diagram-frame.ts writes it as a
 * `srcdoc` that loads this script and nothing else. Revalidated on each load (public/_headers), as it has no hash in its name.
 */
export const DIAGRAM_FRAME_SCRIPT = '/diagram-frame.js'

/**
 * The diagram frame's wrapper page: an empty page at the app's own address that holds the drawing frame, served with
 * the wrapper's policy as its header (public/_headers; build-support/diagram-frame.ts emits it as `diagram-wrapper.html`).
 * An address, not a `srcdoc`, because Firefox reads `'self'` in a policy a frame inherits against the address of the page
 * it inherited it from (Gecko bug 1721296): under a srcdoc wrapper that is `about:srcdoc`, so the drawing page could load
 * no script. The drawing page itself stays a sandboxed `srcdoc`.
 */
export const DIAGRAM_WRAPPER_PAGE = '/diagram-wrapper'

/**
 * One diagram per way Mermaid 12.3.0 would fetch an address while it draws: an image shape (two key forms), HTML in a
 * label and in a note, a sequence participant's icon (also on the diagram's first line and after a block's `end`) or
 * details, an address in a style, and an address spelled with character references (`&#117;rl(`) in a state `classDef`,
 * a class `style` and a `<br style>` in an architecture label, and addresses joined by Mermaid's own preprocessing (a
 * directive, or the `;` it drops from a `style` or `classDef` line). Mermaid draws in a sandboxed frame with no network (src/screens/chat/markdown/diagram-frame.ts), so each draws
 * or fails there and fetches nothing either way. The demo answers "the diagrams that load images" with these
 * (src/agent/mock-script.ts); e2e/diagram-types.spec.ts checks no request leaves the browser while they render; each
 * parses as Mermaid (src/agent/mock-diagrams.test.ts), so each really asks for its `/fetch-probe/` address while drawn.
 */
export const FETCH_ATTACK_SAMPLES: readonly string[] = [
  'flowchart LR\n  A@{ img: "/fetch-probe/image-shape", label: "Logo", pos: "t", w: 60, h: 60 }',
  'flowchart LR\n  A@{ "img": "/fetch-probe/image-shape-quoted", label: "Logo" }',
  'flowchart LR\n  A["<img src=\'/fetch-probe/label-img\'>"] --> B[Shop]',
  'sequenceDiagram\n  participant A\n  properties A: {"icon": "/fetch-probe/actor-icon"}\n  A->>A: Checks the order',
  'sequenceDiagram\n  A->>B: Asks\n  Note over A: <img src="/fetch-probe/note-img">',
  'stateDiagram-v2\n  [*] --> Asked\n  classDef probe background-image:url(/fetch-probe/style-url)\n  class Asked probe',
  // A participant's properties or details on the line that opens the diagram or closes a block.
  'sequenceDiagram properties A: {"icon": "/fetch-probe/actor-icon-first-line"}\n  A->>A: Checks the order',
  'sequenceDiagram\n  participant A\n  loop Daily\n    A->>A: Checks the order\n  end properties A: {"icon": "/fetch-probe/actor-icon-after-end"}',
  'sequenceDiagram details A: /fetch-probe/details\n  A->>A: Checks the order',
  // An address spelled with character references, which Mermaid's sanitizer decodes into `url(`.
  'stateDiagram-v2\n  [*] --> A\n  classDef x filter:&#117;rl(/fetch-probe/s1)\n  class A x',
  'classDiagram\n  class A\n  style A filter:&#117;rl(/fetch-probe/c1)',
  'architecture-beta\n  service s"<br style=\'display:block;width:10px;height:10px;background-image:&#117;rl(/fetch-probe/arch)\'>"[S]',
  // Mermaid's own internal marker for `&#117;`, which its last pass over the figure turns back into one.
  'stateDiagram-v2\n  [*] --> A\n  classDef x filter:\uFB02\u00B0\u00B0117\u00B6\u00DFrl(/fetch-probe/marker)\n  class A x',
  // Text Mermaid's own preprocessing joins into `url(` or a tag: a directive it removes, the last `;` it
  // drops from a `classDef` or `style` line that holds a `#`, and a participant's properties with a `(` in its name.
  'stateDiagram-v2\n  [*] --> A\n  classDef x filter:url%%{x}%%(/fetch-probe/directive)\n  class A x',
  'stateDiagram-v2\n  [*] --> A\n  classDef x fill:#fff,filter:url;(/fetch-probe/classdef-semicolon)\n  class A x',
  'classDiagram\n  class A\n  style A fill:#fff,filter:url;(/fetch-probe/style-semicolon)',
  'classDiagram\n  class A\n  style A fill:#fff,filter:#117;;rl(/fetch-probe/style-semicolon-reference)',
  'sequenceDiagram\n  participant A\n  properties%%{x}%% A: {"icon": "/fetch-probe/actor-icon-directive"}\n  A->>A: Checks the order',
  'sequenceDiagram\n  participant A(x)\n  properties A(x): {"icon": "/fetch-probe/actor-icon-bracket"}\n  A(x)->>A(x): Checks the order',
  // A ; the state or block diagram drops, a CSS comment stylis removes, properties after accDescr.
  'stateDiagram-v2\n  [*] --> A\n  classDef x filter:ur;l(/fetch-probe/state-semicolon)\n  class A x',
  'block-beta\n  A\n  classDef x filter:ur;l(/fetch-probe/block-semicolon)\n  class A x',
  'stateDiagram-v2\n  [*] --> A\n  classDef x --color-x:u/**/rl(/fetch-probe/css-comment),filter:var(--color-x)\n  class A x',
  'sequenceDiagram\n  participant A\n  accDescr { a: b } properties A: {"icon": "/fetch-probe/acc-descr"}\n  A->>A: hi',
]
