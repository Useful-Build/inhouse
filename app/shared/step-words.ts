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
  // A whole fix's steps on one card (server/egress/fix-steps.ts): no one tool's, so it names none.
  mcp__actions__propose_fix: 'Getting the whole fix ready for your OK',
  // Made in Inhouse, so there's no tool to name.
  mcp__actions__purchase_order_create: 'Preparing a purchase order',
}

/** The `inhouse` server's tools to a step's words. */
export const MCP_LABELS: Readonly<Record<string, string>> = {
  memory_search: 'Checking what it remembers',
  memory_list: 'Checking what it remembers',
  memory_save: 'Saving a memory',
  memory_update: 'Changing a memory',
  memory_forget: 'Forgetting a memory',
  history_search: 'Looking at past tasks',
  history_read: 'Reading a past task',
  // The Library tools (server/mcp/tools/library).
  library_search: 'Searching your Library',
  library_get: 'Opening a file from your Library',
  library_delete: 'Asking to delete files from your Library',
  // A finished row can't always tell that the call was refused, so a change says only that it was worked on ("Worked on
  // removing a routine") and a request or a message only that it was prepared. A question shows on its own card, so it
  // is said plainly.
  approval_request: 'Preparing a request for your OK',
  approval_get: 'Checking an approval',
  approval_list: 'Checking your approvals',
  approval_withdraw: 'Working on taking back an approval',
  question_ask: 'Asking you a question',
  connect_propose: 'Working on a tool suggestion',
  routine_create: 'Working on a new routine',
  routine_list: 'Looking at your routines',
  routine_update: 'Working on a routine change',
  routine_delete: 'Working on removing a routine',
  routine_run_now: 'Working on a routine run',
  notification_send: 'Preparing a message for your team',
  member_find: 'Looking for a teammate',
  skill_save: 'Working on a skill',
  check_back: 'Working on a time to check back',
  supply_get: 'Working out what to reorder',
  supply_save: 'Working on your supplier details',
  purchase_order_close: 'Closing a purchase order',
  make_image: 'Working on your images',
  remove_background: 'Working on your images',
  show_images: 'Choosing your images',
}

/** An image tool's step when its pictures go in a file the answer makes: the chat shows the file, so the step is all it says of them. */
export const FILE_IMAGES_LABEL = 'Making images for your file'
/** A script is its own step. `code_run` on the `apps` server (invocations.ts `CODE_RUN_TOOL`). */
export const SCRIPT_LABEL = 'Working through your data'
/** Code mode's listing of what a script can call (`code_describe` on the `apps` server). */
export const DESCRIBE_LABEL = 'Checking what your tools can do'
export const GENERIC_LABEL = 'Using one of your tools'
/** A connected tool that only reads and still asks first. */
export const ASK_READ_LABEL = 'Asking to read in one of your tools'
/** A connected tool asked only for what it takes (egress/listed-writes.ts `SCHEMA_ASK`): nothing is read or changed, and nobody is asked. */
export const TOOL_INPUTS_LABEL = "Looking up a tool's inputs"
