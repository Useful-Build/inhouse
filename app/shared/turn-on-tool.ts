// What a Today card says when the change its problem needs is one of a tool's own, switched off on its page in Connectors: what turning it
// on lets the agent do, then the switch by the title the tool's page shows, so a person can find it. The product
// (server/today/can.ts) and the demo (src/agent/mock-scenes.ts) both read it.
import type { ToolNeed } from './contract/today-actions.ts'
import { toolTitle } from './tool-text.ts'

/** The step, as the end of "Ask Sam to ...". */
export const turnOnTool = (need: ToolNeed, tool: { name: string; title: string | null }): string =>
  `let your Inhouse agent ${need.does} (turn on “${toolTitle(tool)}” in Plugins > Connectors)`
