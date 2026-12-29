// The decided lists (decision log: "Engine built-in tools", "Engine bundled skills and plugins", Q7). A change here is
// a product decision, not a code change: test/guards/lists.test.ts pins each list.

/**
 * The 15 built-in tools the agent keeps. Everything else the engine offers is off. `AskUserQuestion` left the decided
 * 20 (2026-12-03): the product asks through `question_ask`, and the pinned CLI (SDK 0.3.354)
 * never registers it here anyway (no `canUseTool` host: the container probe's `init.tools` lacks it, P0 S2 saw the same).
 * Four more can't work here. ListMcpResourcesTool and ReadMcpResourceTool come only with a server that offers MCP
 * resources, and none of ours does. WaitForMcpServers comes only with tool search off, and it is on here (ToolSearch
 * itself does the waiting). TaskStop only stops a background task, and none can start (agents.ts `HELPER_ENV`).
 */
export const BUILT_IN_TOOLS = [
  // Files and search
  'Read',
  'Write',
  'Edit',
  'Glob',
  'Grep',
  // Run code (sandboxed)
  'Bash',
  // Web
  'WebSearch',
  'WebFetch',
  // Thinking helpers
  'Agent',
  'Skill',
  'ToolSearch',
  'TaskCreate',
  'TaskGet',
  'TaskList',
  'TaskUpdate',
] as const

/** Our own MCP server; its tools are `mcp__inhouse__*`. The agent's other one is the hub's `apps` (src/session/mcp-servers.ts). */
export const INHOUSE_MCP_SERVER = 'inhouse'

/**
 * All 16 bundled skills, each turned off. P0 S2 read the first 15 (and the first three `@builtin` plugin ids below) from SDK
 * 0.3.325's init output; the pin is now 0.3.354, whose init output lists the same 16 skills. `dataviz` joined them on
 * 2026-12-05: the agent loaded it and drew a chart as a matplotlib PNG instead of the Mermaid block the system prompt
 * asks for (charts go in the answer as Mermaid; the file skills keep their own chart sections). The container probe
 * asserts the real init output on the pin:
 * `skills` exactly ours, plugins only ours plus `sec-default`, and `/code-review` refused.
 */
export const BUNDLED_SKILLS_OFF = [
  'dataviz',
  'deep-research',
  'update-config',
  'verify',
  'debug',
  'code-review',
  'simplify',
  'batch',
  'fewer-permission-prompts',
  'doctor',
  'loop',
  'claude-api',
  'workflow-authoring',
  'run',
  'run-skill-generator',
  'plugin-authoring',
] as const

/** The built-in plugins turned off (`sec-default` can't be). The last three came with SDK 0.3.354. */
export const BUILT_IN_PLUGINS_OFF = [
  'cc-plugin-agents-md@builtin',
  'cc-plugin-privacy@builtin',
  'cc-plugin-plugin-authoring@builtin',
  'cc-plugin-flag@builtin',
  'cc-plugin-flag-gate@builtin',
  'cc-plugin-verbs@builtin',
] as const

/** Our plugin's name (image/plugin/.claude-plugin/plugin.json); its skills are `inhouse:<skill>`. */
export const PLUGIN_NAME = 'inhouse'

/**
 * The skills the agent may use: ours only, plugin-qualified. Each one added here must exist under image/plugin/skills/.
 */
export const OUR_SKILLS: readonly string[] = ['inhouse:pdf', 'inhouse:word', 'inhouse:spreadsheet', 'inhouse:slides', 'inhouse:skill-creator', 'inhouse:about-inhouse', 'inhouse:skill-scanner', 'inhouse:brand-writing', 'inhouse:design-taste', 'inhouse:visual-design', 'inhouse:images']
