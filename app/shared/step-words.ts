// A step's label in the chat's work rows and trace: fixed words the server picks from the tool's name, never model text.
// Pack-free, so the chat client can read the labels and the old-to-new aliases without pulling in every pack.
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
  approval_request: 'Asking for your OK',
  approval_get: 'Checking an approval',
  approval_list: 'Checking your approvals',
  approval_withdraw: 'Taking back an approval',
  question_ask: 'Asking you a question',
  connect_propose: 'Suggesting a tool to connect',
  routine_create: 'Setting up a routine',
  routine_list: 'Looking at your routines',
  routine_update: 'Changing a routine',
  routine_delete: 'Deleting a routine',
  routine_run_now: 'Starting a routine',
  // Not "Telling": a post may still be waiting for an OK when the step ends.
  notification_send: 'Preparing a message for your team',
  member_find: 'Looking for a teammate',
  skill_save: 'Saving a skill',
  check_back: 'Setting a time to check back',
}

/** A script is its own step. `code_run` on the `apps` server (invocations.ts `CODE_RUN_TOOL`). */
export const SCRIPT_LABEL = 'Working through your data'
/** Code mode's listing of what a script can call (`code_describe` on the `apps` server). */
export const DESCRIBE_LABEL = 'Checking what your tools can do'
export const GENERIC_LABEL = 'Using one of your tools'

/**
 * The labels stored in older traces, read as their new plain words so a past task reads like a new one. The templated
 * labels ("Reading {Tool}", "Asking to change {Tool}") are the two prefix rules below.
 */
export const OLD_STEP_LABELS: Readonly<Record<string, string>> = {
  Starting: 'Getting started',
  Writing: 'Writing your answer',
  'Running a command': 'Working it out',
  'Running a script': 'Working through your data',
  'Using a tool': 'Using one of your tools',
  'Finding a tool': 'Picking the right tool',
  'Asking a helper': 'Bringing in helpers',
  'Writing a file': 'Making a file for you',
  'Editing a file': 'Updating a file',
  'Looking for files': 'Looking through your files',
  'Searching files': 'Searching your files',
  'Searching memory': 'Checking what it remembers',
  'Reading memory': 'Checking what it remembers',
  'Saving to memory': 'Remembering this for next time',
  'Updating memory': 'Updating what it remembers',
  'Searching past tasks': 'Looking at past tasks',
  'Searching the Library': 'Searching your Library',
  'Bringing a file into the task': 'Opening a file from your Library',
  'Waiting for your approval': 'Waiting for your OK',
  Sending: 'Sending your OK',
}

const READ_STAYS: ReadonlySet<string> = new Set(['Reading a file', 'Reading a web page', 'Reading a past task'])
const READ_PREFIX = 'Reading '
const CHANGE_PREFIX = 'Asking to change '

/** A step's words as today's plain words: an old stored label reads as its new one, and the new words stay as they are. */
export function plainStepWords(label: string): string {
  if (Object.hasOwn(OLD_STEP_LABELS, label)) return OLD_STEP_LABELS[label]!
  if (label.startsWith(READ_PREFIX) && !READ_STAYS.has(label)) return `Looking at your ${label.slice(READ_PREFIX.length)}`
  if (label.startsWith(CHANGE_PREFIX)) return `Getting a change ready in ${label.slice(CHANGE_PREFIX.length)}`
  return label
}
