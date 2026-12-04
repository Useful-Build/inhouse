// The Mermaid diagram types the agent is told the chat draws (S-01, S-02): the system prompt names exactly these
// (server/prompt/system.ts CHARTS_LINE), and the demo's "one of each diagram type" answer (src/agent/mock-script.ts) draws
// one of each, which e2e/diagram-types.spec.ts checks in a real browser under the app's CSP. A type goes on this list only
// once that test draws it; one that fails there comes off, so the prompt never names a type the chat can't draw.

/** Each type as its diagram's first word, in the order the prompt names them. Charts first. */
export const PROMPT_DIAGRAM_TYPES = [
  'xychart-beta', 'pie', 'quadrantChart', 'flowchart', 'sequenceDiagram', 'stateDiagram-v2', 'erDiagram', 'gantt', 'timeline', 'journey',
] as const

export type PromptDiagramType = (typeof PROMPT_DIAGRAM_TYPES)[number]

/**
 * One diagram per way Mermaid 12.3.0 would fetch an address while it draws: an image shape (two key forms), HTML in a
 * label and in a note, a sequence participant's icon, and an address in a style. The chat refuses each before Mermaid
 * sees it (src/screens/chat/markdown/diagram-svg.ts checkSource). The demo answers "the diagrams that load images" with
 * these (src/agent/mock-script.ts); e2e/diagram-types.spec.ts checks every card shows its source and the page requests
 * nothing while they render; each parses as Mermaid (src/agent/mock-diagrams.test.ts), so each would draw, and fetch its
 * `/fetch-probe/` address, if the check let it through.
 */
export const FETCH_ATTACK_SAMPLES: readonly string[] = [
  'flowchart LR\n  A@{ img: "/fetch-probe/image-shape", label: "Logo", pos: "t", w: 60, h: 60 }',
  'flowchart LR\n  A@{ "img": "/fetch-probe/image-shape-quoted", label: "Logo" }',
  'flowchart LR\n  A["<img src=\'/fetch-probe/label-img\'>"] --> B[Shop]',
  'sequenceDiagram\n  participant A\n  properties A: {"icon": "/fetch-probe/actor-icon"}\n  A->>A: Checks the order',
  'sequenceDiagram\n  A->>B: Asks\n  Note over A: <img src="/fetch-probe/note-img">',
  'stateDiagram-v2\n  [*] --> Asked\n  classDef probe background-image:url(/fetch-probe/style-url)\n  class Asked probe',
]
