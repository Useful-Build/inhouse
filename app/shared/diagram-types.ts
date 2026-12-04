// The Mermaid diagram types the agent is told the chat draws (S-01, S-02): the system prompt names exactly these
// (server/prompt/system.ts CHARTS_LINE), and the demo's "one of each diagram type" answer (src/agent/mock-script.ts) draws
// one of each, which e2e/diagram-types.spec.ts checks in a real browser under the app's CSP. A type goes on this list only
// once that test draws it; one that fails there comes off, so the prompt never names a type the chat can't draw.

/** Each type as its diagram's first word, in the order the prompt names them. Charts first. */
export const PROMPT_DIAGRAM_TYPES = [
  'xychart-beta', 'pie', 'quadrantChart', 'flowchart', 'sequenceDiagram', 'stateDiagram-v2', 'erDiagram', 'gantt', 'timeline', 'journey',
] as const

export type PromptDiagramType = (typeof PROMPT_DIAGRAM_TYPES)[number]
