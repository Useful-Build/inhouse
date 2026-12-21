// A step's label in the chat's work rows and trace: fixed words the server picks from the tool's name, never model text.
// Pack-free, so the chat client can read the labels without pulling in every pack.
/** Tool names (the SDK's built-ins and the `inhouse` server's) to a step's words. Anything else: `GENERIC_LABEL`. */
export const STEP_LABELS: Readonly<Record<string, string>> = {
  WebFetch: 'Reading a web page',
  WebSearch: 'Searching the web',
  Read: 'Reading a file',
  Write: 'Making a file for you',
  Edit: 'Updating a file',
  Glob: 'Looking through your files',
  Grep: 'Searching your files',
  Bash: 'Working it out',
  Task: 'Bringing in helpers',
  Agent: 'Bringing in helpers',
  TodoWrite: 'Planning the steps',
  ToolSearch: 'Picking the right tool',
  Skill: 'Following your skill',
}

/** The `inhouse` server's tools to a step's words. */
export const MCP_LABELS: Readonly<Record<string, string>> = {
  memory_search: 'Checking what it remembers',
  memory_list: 'Checking what it remembers',
  memory_save: 'Remembering this for next time',
  memory_update: 'Updating what it remembers',
  memory_forget: 'Forgetting a memory',
  history_search: 'Looking at past tasks',
  history_read: 'Reading a past task',
  // The Library tools (server/mcp/tools/library).
  library_search: 'Searching your Library',
  library_get: 'Opening a file from your Library',
  library_delete: 'Asking to delete files from your Library',
  // A finished row can't always tell that the call was refused, so a step that changes or asks for something says only
  // that it was worked on: "Worked on removing a routine" is true either way.
  approval_request: 'Working on a request for your OK',
  approval_get: 'Checking an approval',
  approval_list: 'Checking your approvals',
  approval_withdraw: 'Working on taking back an approval',
  question_ask: 'Working on a question for you',
  connect_propose: 'Working on a tool suggestion',
  routine_create: 'Working on a new routine',
  routine_list: 'Looking at your routines',
  routine_update: 'Working on a routine change',
  routine_delete: 'Working on removing a routine',
  routine_run_now: 'Working on a routine run',
  notification_send: 'Working on a message for your team',
  member_find: 'Looking for a teammate',
  skill_save: 'Working on a skill',
  check_back: 'Working on a time to check back',
}

/** A script is its own step. `code_run` on the `apps` server (invocations.ts `CODE_RUN_TOOL`). */
export const SCRIPT_LABEL = 'Working through your data'
/** Code mode's listing of what a script can call (`code_describe` on the `apps` server). */
export const DESCRIBE_LABEL = 'Checking what your tools can do'
export const GENERIC_LABEL = 'Using one of your tools'
