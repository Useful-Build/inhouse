// The options builder: the session's `query()` options with every guard on. Runs inside the session process, around
// the base options R1 builds (src/session/core.ts). Whatever the base carries, the guarded fields below are ours: a
// base that tries to set one of them is refused (thrown), never merged.
import { isIP } from 'node:net'
import { basename, join } from 'node:path'
import type { HookCallbackMatcher, HookEvent, Options } from '@anthropic-ai/claude-agent-sdk'
import type { RunConfig } from '../protocol/local.ts'
import { ACTIONS_SERVER, APPS_SERVER, mcpServerUrls, type McpServerName } from '../session/mcp-servers.ts'
import type { QueryGuards, RunContext } from '../session/seam.ts'
import { DENIED_AGENT_TYPES, HELPER_ENV, helperDefinitions, helperHook } from './agents.ts'
import { auditHook, deniedEntry, recordToolCall } from './audit.ts'
import { deferHook } from './defer.ts'
import { outputsHook, type OutputsRules } from './outputs.ts'
import { BRAND_PLUGIN_NAME } from '../../../shared/protocol/brand-skills.ts'
import { LOCAL_NAMES, LOCAL_SUFFIXES, hasReservedLabel, isLocalHostName } from '../../../shared/protocol/webfetch-hosts.ts'
import { ALLOWED_SKILLS, BUILT_IN_PLUGINS_OFF, BUILT_IN_TOOLS, BUNDLED_SKILLS_OFF, INHOUSE_MCP_SERVER } from './lists.ts'
import { CLI_WRAPPER, PLUGIN_DIR, RUNNER_DIR, USERS_ROOT, WORK_ROOT, userPaths, validSessionKey, type UserPaths } from './paths.ts'
import { POOL_SIZE, poolUserName } from './users.ts'
import { typedOnlyHosts, webFetchAllowRules, webFetchHook } from './webfetch.ts'
import { typedLinkKey } from '../../../shared/protocol/typed-links.ts'

type Settings = Exclude<Options['settings'], string | undefined>

/** The tool the SDK adds for structured output (Agent SDK structured outputs docs, read 2026-11-20). */
export const STRUCTURED_OUTPUT_TOOL = 'StructuredOutput'

/** Options only the guards set. A base that carries any of them is refused. */
export const GUARDED_OPTIONS = [
  'tools',
  'allowedTools',
  'disallowedTools',
  'permissionMode',
  'allowDangerouslySkipPermissions',
  'canUseTool',
  'permissionPromptToolName',
  'sandbox',
  'settings',
  'skills',
  'plugins',
  'strictMcpConfig',
  'additionalDirectories',
  'extraArgs',
  'executable',
  'executableArgs',
  'pathToClaudeCodeExecutable',
  'spawnClaudeCodeProcess',
  'agents',
  // A settings key, so `settings` being ours already covers it; listed in case a base spreads it at the top level.
  'disableBundledSkills',
] as const

export class GuardConfigError extends Error {}

export type QueryGuardDeps = {
  /** The container's own addresses, denied to sandboxed commands (src/proxy/proc-net.ts's `hostAddresses`). */
  hostAddresses: () => string[]
  workRoot?: string
  usersRoot?: string
  pluginDir?: string
  /** The CLI the SDK starts (the wrapper that sets the session's process limit). */
  cliPath?: string
  auditTimeoutMs?: number
}

export { LOCAL_NAMES, LOCAL_SUFFIXES }

/**
 * A WebFetch domain must be a public DNS name, written as the URL parser writes it: never an IP literal (in any form
 * the parser reads as one, `1.2` or `0x7f.1` included), a local name or one of this container's own addresses.
 */
export function assertFetchDomain(domain: string, hostAddresses: readonly string[]): void {
  let host: string
  try {
    host = new URL(`http://${domain}/`).hostname
  } catch {
    throw new GuardConfigError(`webFetchDomains: "${domain}" is not a host name`)
  }
  if (host !== domain || host.endsWith('.')) throw new GuardConfigError(`webFetchDomains: "${domain}" must be written as "${host.replace(/\.$/, '')}"`)
  const why = fetchHostRefusal(host, hostAddresses)
  if (why !== null) throw new GuardConfigError(`webFetchDomains: "${domain}" ${why}`)
}

/**
 * Why a host (as the URL parser writes it) is never one WebFetch may reach, or null when it may: an IP literal (in any
 * form the parser reads as one), a local name, one of this container's own addresses, or a reserved label. The same
 * rule for a listed domain and, with WebFetch open to any public host, for every URL's host.
 */
export function fetchHostRefusal(host: string, hostAddresses: readonly string[]): string | null {
  const bare = host.replace(/^\[|\]$/g, '')
  if (isIP(bare) !== 0) return 'is an IP address'
  if (isLocalHostName(host)) return 'is a local name'
  if (hostAddresses.includes(host)) return 'is this container'
  // Reserved labels (`--` in the third and fourth places, so punycode too): see shared/protocol/webfetch-hosts.ts.
  if (hasReservedLabel(host)) return 'has a reserved label (`--` in the third and fourth places)'
  return null
}

export function createQueryGuards(deps: QueryGuardDeps): QueryGuards {
  const workRoot = deps.workRoot ?? WORK_ROOT
  const usersRoot = deps.usersRoot ?? USERS_ROOT
  const pluginDir = deps.pluginDir ?? PLUGIN_DIR
  const cliPath = deps.cliPath ?? CLI_WRAPPER
  return {
    kind: 'production',
    apply: (base, config, run) => guardedOptions(base, config, run, { ...deps, workRoot, usersRoot, pluginDir, cliPath }),
  }
}

export function guardedOptions(
  base: Options,
  config: Pick<RunConfig, 'webFetchDomains' | 'webFetchTyped' | 'webSearch' | 'outputFormat' | 'brandSkills' | 'agents' | 'subagentModel' | 'actions' | 'fileCaps'>,
  run: RunContext,
  deps: QueryGuardDeps & { workRoot: string; usersRoot: string; pluginDir: string; cliPath: string },
): Options {
  for (const key of GUARDED_OPTIONS) {
    if (Object.hasOwn(base, key) && (base as Record<string, unknown>)[key] !== undefined) {
      throw new GuardConfigError(`the base options set "${key}", which only the guards set`)
    }
  }
  // Structured output only as the run config asks: the base's outputFormat must be the config's, or absent with it.
  if (JSON.stringify(base.outputFormat ?? null) !== JSON.stringify(config.outputFormat ?? null)) {
    throw new GuardConfigError("the base options' outputFormat isn't the run config's")
  }
  if (!Array.isArray(base.settingSources) || base.settingSources.length !== 0) {
    throw new GuardConfigError('settingSources must be [] (no settings file is read)')
  }
  const cwd = base.cwd
  // Exactly <workRoot>/<key>: no trailing slash, no doubled one, nothing that only normalises to a session folder.
  if (typeof cwd !== 'string' || !validSessionKey(basename(cwd)) || cwd !== join(deps.workRoot, basename(cwd))) {
    throw new GuardConfigError('cwd must be a session folder under the work root')
  }
  // HOME and TMPDIR: the session user's own folders, outside the session folder (src/guards/host.ts makes them).
  let own: UserPaths
  try {
    own = userPaths(base.env?.USER, deps.usersRoot)
  } catch {
    throw new GuardConfigError('USER must be a plain user name')
  }
  const home = own.home
  if (base.env?.HOME !== home) throw new GuardConfigError("HOME must be the session user's own home")
  if (base.env?.TMPDIR !== own.tmp) throw new GuardConfigError("TMPDIR must be the session user's own temp folder")
  // The helpers' caps and the foreground switches (src/guards/agents.ts): exactly these values, whatever the base says.
  for (const [k, v] of Object.entries(HELPER_ENV)) if (base.env?.[k] !== v) throw new GuardConfigError(`${k} must be ${v}`)
  if (base.env?.CLAUDE_CODE_SUBAGENT_MODEL_FORCE !== undefined) throw new GuardConfigError('CLAUDE_CODE_SUBAGENT_MODEL_FORCE must not be set (a helper runs on its own model)')
  const servers = Object.keys(base.mcpServers ?? {})
  // `actions` (M2's write tools) only on a run that asked for it (N6); nothing sends that in Stage 1 (N2).
  const allowedServers: string[] = [INHOUSE_MCP_SERVER, APPS_SERVER, ...(config.actions === true ? [ACTIONS_SERVER] : [])]
  if (servers.some((s) => !allowedServers.includes(s))) throw new GuardConfigError(`only the ${allowedServers.map((s) => `"${s}"`).join(', ')} MCP servers are allowed on this run`)
  // Ours are the root's proxy over http, each at its own route (`/mcp/`, `/hub/`, `/actions/`): never a program to run,
  // never another host or route.
  for (const name of servers as McpServerName[]) {
    const server = base.mcpServers![name]!
    if (server.type !== 'http') throw new GuardConfigError(`the "${name}" MCP server must be an http server`)
    const proxy = base.env?.INHOUSE_PROXY_URL
    if (!proxy || server.url !== mcpServerUrls(proxy)[name]) throw new GuardConfigError(`the "${name}" MCP server must be the proxy's own route for it`)
  }

  // WebSearch only when the run config turns it on (P8a S: the brand's `t:websearch`, off by default); absent is off.
  const webSearch = config.webSearch === true
  const builtIns = BUILT_IN_TOOLS.filter((t) => t !== 'WebSearch' || webSearch)
  // The helpers, only as the run config sends them; with none, the Agent tool has nothing it may start.
  if ((config.agents === undefined) !== (config.subagentModel === undefined)) throw new GuardConfigError('agents and subagentModel come together')
  const agents = config.agents !== undefined && config.subagentModel !== undefined ? helperDefinitions(config.agents, config.subagentModel, webSearch) : null
  const brandSkills = (config.brandSkills ?? []).map((s) => s.name)

  const hostAddresses = deps.hostAddresses()
  // null: WebFetch to any public host (the hook refuses local, IP and own hosts per URL); a list: only those.
  const domains = config.webFetchDomains === null ? null : [...config.webFetchDomains]
  for (const d of domains ?? []) assertFetchDomain(d, hostAddresses)
  // The links the person typed, with a list only; each exactly as `typedLinkKey` writes it, on a host the rule above
  // would take (the protocol checked both; a start that slipped past fails here, loudly).
  const typed = [...(config.webFetchTyped ?? [])]
  if (typed.length > 0 && domains === null) throw new GuardConfigError('webFetchTyped comes only with a list')
  for (const l of typed) {
    if (typedLinkKey(l) !== l) throw new GuardConfigError('webFetchTyped: a link not written as typedLinkKey writes it')
    assertFetchDomain(new URL(l).hostname, hostAddresses)
  }
  // A permission rule's absolute path starts with `//`.
  const abs = (p: string) => `/${p}`
  const settings: Settings = {
    permissions: {
      deny: [
        `Edit(${abs(cwd)}/.claude)`,
        `Edit(${abs(cwd)}/.claude/**)`,
        `Edit(${abs(cwd)}/.mcp.json)`,
        `Edit(${abs(home)})`,
        `Edit(${abs(home)}/**)`,
        'Edit(//opt/**)',
        `Read(${abs(RUNNER_DIR)}/**)`,
        'Read(//root/**)',
        'Read(//home/**)',
        // Read, Glob and Grep run in-process, unsandboxed, as the session's uid: no other process's /proc entries
        // (their command lines), and none of the shared tmp folders (the session's TMPDIR is its user's own folder).
        'Read(//proc/**)',
        'Read(//tmp/**)',
        'Read(//var/tmp/**)',
        'Read(//dev/shm/**)',
        'Read(//dev/mqueue/**)',
        // Every other pool user's home and temp folder, by name: their modes are the owner's to change (a session can
        // chmod its own temp folder open), so the walls between sessions can't rest on modes alone. Its own stay
        // readable.
        ...Array.from({ length: POOL_SIZE }, (_, i) => poolUserName(i))
          .filter((u) => u !== base.env?.USER)
          .map((u) => `Read(${abs(join(deps.usersRoot, u))}/**)`),
        // No fork (a copy of the whole conversation with the main agent's tools) and no built-in agent, by name too:
        // the engine switches already turn them off (HELPER_ENV), and the allow rules name only our two helpers.
        ...DENIED_AGENT_TYPES.map((t) => `Agent(${t})`),
      ],
    },
    skillOverrides: Object.fromEntries(BUNDLED_SKILLS_OFF.map((s) => [s, 'off' as const])),
    // WebFetch's preflight (the CLI asks api.anthropic.com's domain lookup about each host before fetching) is off: the
    // container reaches no Anthropic host but through the model route, so the lookup fails and every fetch with it
    // ("Unable to verify if domain ... is safe to fetch"; M1-P's sandbox run, 2026-11-26). Our own rules decide instead:
    // the listed hosts (the allow rules and the WebFetch hook here) and the egress's host list and leak check. It also
    // keeps the brand's hostnames from going to that lookup. SDK 0.3.328 Settings `skipWebFetchPreflight`.
    skipWebFetchPreflight: true,
    // No commit or PR attribution: without it Claude Code puts a reminder about Co-Authored-By trailers and PR footers
    // into the person's first message, text for a coding agent that this agent never needs (house trace, 2026-12-11;
    // Agent SDK "Turn off the context your agent replaces"). The object form, not `false`: older CLIs reject `false`, and
    // one rejected key makes the CLI drop this whole settings object, deny rules included.
    attribution: { commit: '', pr: '' },
    enabledPlugins: Object.fromEntries(BUILT_IN_PLUGINS_OFF.map((p) => [p, false])),
  }

  const ours: Partial<Record<HookEvent, HookCallbackMatcher[]>> = {
    PreToolUse: preToolUseHooks(domains, hostAddresses, run, cwd, { tmpDir: own.tmp, allowedTypes: config.fileCaps.allowedTypes }, deps.auditTimeoutMs, { agents: config.agents, webSearch }, typed),
  }
  const hooks: Partial<Record<HookEvent, HookCallbackMatcher[]>> = { ...base.hooks }
  for (const [event, matchers] of Object.entries(ours) as [HookEvent, HookCallbackMatcher[]][]) {
    hooks[event] = [...matchers, ...(base.hooks?.[event] ?? [])]
  }

  return {
    ...base,
    // The SDK's StructuredOutput tool only with structured output asked for (outputFormat); never otherwise.
    tools: [...builtIns, ...(config.outputFormat ? [STRUCTURED_OUTPUT_TOOL] : [])],
    // Pre-approved; `dontAsk` refuses everything else. Edits only inside the session folder (the deny rules above
    // carve out .claude/ and .mcp.json, and name the home; the outputs hook narrows them to its `outputs/`) and the
    // session user's own temp folder: Bash already writes it (`allowWrite` below), it is that uid's alone, and the
    // release wipes it, so a script or notes written there with Write never outlive the session or reach another one.
    // WebFetch to the listed domains, or any (null: the hook decides). A typed link's host gets a rule of its own;
    // the hook lets only that exact link through there, once.
    // The Agent tool never bare: only `Agent(researcher)` and `Agent(analyst)`, and only on a run with helpers.
    allowedTools: [
      ...builtIns.filter((t) => t !== 'Edit' && t !== 'Write' && t !== 'WebFetch' && t !== 'Agent'),
      `Edit(${abs(cwd)}/**)`,
      `Edit(${abs(own.tmp)}/**)`,
      ...webFetchAllowRules(domains),
      ...webFetchAllowRules(typedOnlyHosts(domains, typed)),
      ...(agents ? Object.keys(agents).map((n) => `Agent(${n})`) : []),
      `mcp__${INHOUSE_MCP_SERVER}`,
      `mcp__${APPS_SERVER}`,
      ...(config.actions === true ? [`mcp__${ACTIONS_SERVER}`] : []),
      ...(config.outputFormat ? [STRUCTURED_OUTPUT_TOOL] : []),
    ],
    // Our two helpers, their tools and models set here (src/guards/agents.ts); the server sends their words only.
    ...(agents ? { agents } : {}),
    permissionMode: 'dontAsk',
    strictMcpConfig: true,
    settings,
    // Ours, plus the brand's own (`brand:<name>`, written root-owned by the root before this session started; their
    // frontmatter holds only a name and a description, so a brand skill can't widen anything set here).
    skills: [...ALLOWED_SKILLS, ...brandSkills.map((n) => `${BRAND_PLUGIN_NAME}:${n}`)],
    plugins: [
      { type: 'local', path: deps.pluginDir, skipMcpDiscovery: true },
      ...(brandSkills.length > 0 ? [{ type: 'local' as const, path: own.brandPlugin, skipMcpDiscovery: true }] : []),
    ],
    // The wrapper caps the session's processes (RLIMIT_NPROC) before it runs the SDK's CLI: a fork bomb can't starve
    // the release's kill and wipe and so quarantine the uid.
    pathToClaudeCodeExecutable: deps.cliPath,
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      network: {
        // Bash reaches no network at all: the WebFetch list is WebFetch's alone, and Bash never reaches
        // this container or its root's ports.
        allowedDomains: [],
        strictAllowlist: true,
        deniedDomains: [...new Set([...LOCAL_NAMES, ...hostAddresses])],
        allowLocalBinding: false,
        allowAllUnixSockets: false,
      },
      filesystem: {
        // Out of Bash's view: every other session's folder and every other user's home and temp folder. Its own come
        // back. The temp folder is also Bash's to write: its own `$TMPDIR` is a folder in it, and the sandbox's bridge
        // sockets sit in it (hidden with the rest of the users root unless it's given back whole). The home is read
        // only, as for any sandboxed command.
        denyRead: [deps.workRoot, deps.usersRoot, '/home', RUNNER_DIR, '/root'],
        allowRead: [cwd, home, own.tmp],
        allowWrite: [own.tmp],
      },
    },
    hooks,
  }
}

/**
 * Our PreToolUse hooks, in order: the helper hook (src/guards/agents.ts), the WebFetch hook and the outputs hook
 * (src/guards/outputs.ts: the file tools write only under the session folder's `outputs/`, and never a file whose
 * extension names a type the run can't save), each of which records a 'deny' audit entry for a call it refuses (so the
 * trace can mark that call: p3-eval-observability rev 2 rec 6), the defer hook, then the blocking audit hook for every
 * call. `workDir`: the session folder (the run's cwd); `outputs`: the user's own temp folder and the run's
 * `fileCaps.allowedTypes`.
 */
export function preToolUseHooks(
  domains: readonly string[] | null,
  hostAddresses: readonly string[],
  run: RunContext,
  workDir: string,
  outputs: OutputsRules,
  auditTimeoutMs?: number,
  helpers: { agents: RunConfig['agents']; webSearch: boolean } = { agents: undefined, webSearch: false },
  typed: readonly string[] = [],
): HookCallbackMatcher[] {
  const recordDenied = async (input: Parameters<typeof deniedEntry>[0]) => recordToolCall(run, await deniedEntry(input), auditTimeoutMs)
  return [
    helperHook(helpers.agents, helpers.webSearch, recordDenied),
    webFetchHook(domains, hostAddresses, undefined, recordDenied, typed),
    outputsHook(workDir, outputs, recordDenied),
    deferHook(run),
    auditHook(run, auditTimeoutMs),
  ]
}
