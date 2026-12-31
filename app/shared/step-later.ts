// The step words Today's first load can do without (the chat loads them just after it, src/screens/chat/step-data.ts):
// an older stored label read as today's, and what a reviewed connected tool did.
//
// A read is said in our own words: a verb from the tool's name picks ours, and the last thing the name says it reads picks
// our word for it. Nothing from the server's text is ever shown: a name with no word listed here says only that it looked
// something up.

import { MCP_LABELS } from './step-words.ts'

/**
 * The vendors whose servers we reviewed: the hub's manifests (the built-in Slack and the catalog's). A connection wears
 * one as its logo only when its exact address earned it (shared/known-logo.ts).
 */
export const REVIEWED_VENDORS: ReadonlySet<string> = new Set([
  'slack', 'klaviyo', 'notion', 'linear', 'airtable', 'xero', 'canva', 'mailchimp', 'gorgias', 'stripe', 'paypal', 'intercom',
  'customerio', 'square', 'shipbob', 'loopreturns', 'triplewhale', 'higgsfield',
])

/** Words said as their own plural, by their singular or plural in a name. */
const PLURALS = [
  'account', 'action', 'agent', 'allowlist', 'app', 'application', 'approval', 'article', 'audience', 'automation',
  'balance', 'base', 'blocklist', 'box', 'brand', 'button', 'calendar', 'campaign', 'category', 'channel', 'color',
  'comment', 'connector', 'contact', 'conversation', 'coupon', 'customer', 'design', 'dispute', 'document', 'domain',
  'element', 'email', 'event', 'example', 'field', 'file', 'flow', 'folder', 'form', 'goal', 'group', 'invoice', 'issue',
  'item', 'label', 'list', 'location', 'logo', 'macro', 'member', 'message', 'metric', 'note', 'opportunity', 'order',
  'page', 'payment', 'permission', 'plan', 'policy', 'product', 'profile', 'project', 'queue', 'record', 'refund', 'report',
  'return', 'review', 'routine', 'rule', 'scenario', 'segment', 'session', 'setting', 'shipment', 'skill', 'snippet', 'source',
  'subscription', 'table', 'tag', 'task', 'team', 'template', 'thread', 'ticket', 'token', 'tool', 'transaction', 'translation',
  'variant', 'version', 'view', 'webhook', 'widget', 'workflow', 'workspace',
] as const

/** Names' words said another way. */
const SAID: Readonly<Record<string, string>> = {
  analytics: 'numbers', asset: 'files', attachment: 'files', attribution: 'attribution', auth: 'your sign-in', billing: 'billing', chat: 'conversations', code: 'coupon codes',
  condition: 'conditions', configuration: 'settings', content: 'content', csat: 'customer ratings', data: 'data', date: 'dates', default: 'defaults', directory: 'the directory',
  documentation: 'help articles', download: 'files', edit: 'edits', execution: 'runs', fee: 'fees', fulfillment: 'fulfillment centers',
  guidance: 'guidance', help: 'help centers', history: 'history', hour: 'hours', html: 'page code', image: 'images', insight: 'numbers', instruction: 'instructions', integration: 'integrations',
  intent: 'intents', inventory: 'stock', knowledge: 'help articles', kpi: 'numbers', log: 'logs', memory: 'saved notes',
  object: 'records', people: 'people', preview: 'previews', private: 'messages', public: 'messages', reasoning: 'reasoning',
  receiving: 'incoming stock', secret: 'settings', self: 'your account', sender: 'senders', shop: 'store details', social: 'social numbers',
  stat: 'numbers', theme: 'themes', tracking: 'tracking', transfer: 'transfers', usage: 'usage', user: 'people', voice: 'brand voice',
}

const plural = (word: string): string => (/(x|ch|sh)$/.test(word) ? `${word}es` : /[^aeiou]y$/.test(word) ? `${word.slice(0, -1)}ies` : `${word}s`)

const NOUNS: ReadonlyMap<string, string> = new Map([
  ...PLURALS.flatMap(w => [[w, plural(w)], [plural(w), plural(w)]] as const),
  ...Object.entries(SAID).flatMap(([w, said]) => [[w, said], [plural(w), said]] as const),
])

/** Names whose words don't say what they read. */
const BY_NAME: Readonly<Record<string, string>> = {
  slack_read_channel: 'Reading messages',
  mailchimp_get_reports_id_domain_performance: 'Reading results by email domain',
  orders_get_shipping_method: 'Reading a shipping method',
  list_routine_runs: 'Reading routine runs',
  slack_read_thread: 'Reading a thread',
  notion_fetch: 'Reading a page',
  notion_search: 'Searching pages',
  notion_connector_search: 'Searching pages',
  stripe_api_search: 'Looking up how it works',
  stripe_api_details: 'Looking up how it works',
  stripe_implementation_planner: 'Looking up how it works',
  stripe_api_read: 'Reading records',
  cio_read_api: 'Reading records',
  cio_auth_status: 'Checking the connection',
  cio_prime: 'Looking up how it works',
  cio_schema: 'Looking up how it works',
  query: 'Searching data',
  get_job: 'Checking a job',
  search_invoicing: 'Searching invoices',
  get_recurring_series: 'Reading invoices',
  search_knowledge_base: 'Searching help articles',
  inventory_history_query_history: 'Searching stock history',
  estimate_image_cost: 'Checking a price',
  estimate_video_cost: 'Checking a price',
  estimate_audio_cost: 'Checking a price',
  // Linear's PascalCase names reach us in lower case with no gap between words, so each is said here.
  listissuelabels: 'Reading labels',
  listprojectlabels: 'Reading labels',
  listinitiativelabels: 'Reading labels',
  listeligibleteamsforskillsharing: 'Reading teams',
  listuserskills: 'Reading skills',
  listteams: 'Reading teams',
  listteammembers: 'Reading members',
  suggestissueproperties: 'Looking up issue options',
  queryissueactivity: 'Reading issue history',
  listissuetemplates: 'Reading templates',
  listusers: 'Reading people',
  getcurrentuser: 'Checking your account',
  searchentities: 'Searching records',
  retrieveentities: 'Reading records',
  describeentitytypes: 'Looking up how it works',
  checktriageresponsibility: 'Checking who is on triage',
  searchdocumentation: 'Searching help articles',
  viewimage: 'Reading an image',
  extractimages: 'Reading images',
  listcycles: 'Reading cycles',
  listdocumenttemplates: 'Reading templates',
  listprojecttemplates: 'Reading templates',
  listinboxnotifications: 'Reading notifications',
  suggestprojectproperties: 'Looking up project options',
  queryprojectactivity: 'Reading project history',
  listprojects: 'Reading projects',
  aggregateprojects: 'Reading project totals',
  listprojectviews: 'Reading views',
  listprojectupdates: 'Reading project updates',
  getprojectupdatedraft: 'Reading a draft update',
  listreviewcriteria: 'Reading review settings',
  getriskassessment: 'Reading review settings',
  listautomations: 'Reading automations',
  listautomationrepositories: 'Reading code repositories',
  listdocuments: 'Reading documents',
  suggestdocumentproperties: 'Looking up document options',
  listteamresources: 'Reading team links',
  listworkspaceresources: 'Reading workspace links',
  listissues: 'Reading issues',
  listissueviews: 'Reading views',
  suggesticonproperties: 'Looking up icons',
  readfile: 'Reading a file',
  readskillguide: 'Looking up how it works',
  // Its older names, where the words above don't say what is read.
  list_cycles: 'Reading cycles',
  list_home_resources: 'Reading home links',
  list_issue_statuses: 'Reading issue statuses',
  get_issue_status: 'Reading issue statuses',
  list_release_pipelines: 'Reading releases',
  list_releases: 'Reading releases',
  get_release: 'Reading releases',
  list_milestones: 'Reading milestones',
  get_milestone: 'Reading milestones',
  get_notifications: 'Reading notifications',
  get_triage_responsibility: 'Checking who is on triage',
  get_diff: 'Reading code changes',
  list_diffs: 'Reading code changes',
  get_status_updates: 'Reading project updates',
}

const SEARCHES: ReadonlySet<string> = new Set(['search', 'find', 'query', 'lookup'])
const CHECKS: ReadonlySet<string> = new Set(['check', 'estimate', 'estimatedeliverydate', 'explain', 'simulate', 'wait'])
/** What comes after one of these says which or whose, not what is read ("profiles for a list"). */
const WHICH: ReadonlySet<string> = new Set(['by', 'for', 'of', 'with'])
/** Words that are also what a tool does: the thing read only when the name has no other ("cio_skills_list"). */
const ALSO_VERBS: ReadonlySet<string> = new Set(['list', 'view', 'download'])

export const LOOKED_UP = 'Looking things up'

/** The words for a read, from our name for the tool without its connection's slug (`search_public`, `get_campaigns`). */
export function connectedRead(vendor: string, tool: string): string {
  if (Object.hasOwn(BY_NAME, tool)) return BY_NAME[tool]!
  const words = tool.split('_')
  // Loop Returns ends every tool's name in "tool".
  if (vendor === 'loopreturns' && words.at(-1) === 'tool') words.pop()
  const cut = words.findIndex(w => WHICH.has(w))
  const what = (cut < 0 ? words : words.slice(0, cut)).filter(w => NOUNS.has(w))
  const noun = what.filter(w => !ALSO_VERBS.has(w)).at(-1) ?? what.at(-1)
  if (noun === undefined) return LOOKED_UP
  const said = NOUNS.get(noun)!
  const verb = words.some(w => SEARCHES.has(w)) ? 'Searching' : words.some(w => CHECKS.has(w)) || said === 'stock' ? 'Checking' : 'Reading'
  return `${verb} ${said}`
}

/**
 * A connected tool's step, for a vendor we reviewed, with the connection's name ("Searching messages in Slack"); null for
 * any other. A change isn't done until someone OKs it, so it is only being made ready; a read that asks first is asked for.
 */
export function connectedStep(vendor: string, does: 'read' | 'askRead' | 'change', tool: string, name: string): string | null {
  if (!REVIEWED_VENDORS.has(vendor)) return null
  if (does === 'askRead') return `${ASKING_TO_READ}${name}`
  return does === 'change' ? `${GETTING_READY}${name}` : `${connectedRead(vendor, tool)} in ${name}`
}

/** A save meant for the whole team: it waits for an admin's Approve, so it is a proposal and never a save. */
export const TEAM_RULE_LABEL = 'Proposing a team rule'

const GETTING_READY = 'Getting a change ready in '
const ASKING_TO_READ = 'Asking to read in '
/** A change to memory, said without a result: true whether the call worked or was refused. */
const MEMORY_UNKNOWN: Readonly<Record<string, string>> = {
  [MCP_LABELS.memory_save!]: 'Working on saving a memory',
  [TEAM_RULE_LABEL]: 'Working on a team rule',
  [MCP_LABELS.memory_update!]: 'Working on changing a memory',
  [MCP_LABELS.memory_forget!]: 'Working on forgetting a memory',
}

/**
 * A finished change's words, by how its call ended: `ran`, it went out, so it was made; `unknown`, nothing says how it
 * ended (an older trace, a call cut off), so its words claim no result. A read that asked first and went out was read; one
 * that failed is only a read that failed, as it may have been refused before it asked anyone. Any other step keeps its words.
 */
export function endedWords(words: string, end: 'ran' | 'unknown' | 'failed'): string {
  if (end !== 'unknown' && words.startsWith(ASKING_TO_READ)) return `Reading from ${words.slice(ASKING_TO_READ.length)}`
  if (end === 'failed') return words
  if (words.startsWith(GETTING_READY)) return `${end === 'ran' ? 'Making' : 'Working on'} a change in ${words.slice(GETTING_READY.length)}`
  return end === 'unknown' && Object.hasOwn(MEMORY_UNKNOWN, words) ? MEMORY_UNKNOWN[words]! : words
}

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
  'Saving to memory': 'Saving a memory',
  'Remembering this for next time': 'Saving a memory',
  'Updating memory': 'Changing a memory',
  'Updating what it remembers': 'Changing a memory',
  'Searching past tasks': 'Looking at past tasks',
  'Searching the Library': 'Searching your Library',
  'Bringing a file into the task': 'Opening a file from your Library',
  'Waiting for your approval': 'Waiting for your OK',
  Sending: 'Sending your OK',
}

/** An old read label named the tool ("Reading Shopify"); today's go on in lower case ("Reading orders in Shopify"). */
const OLD_READ = /^Reading (?=[A-Z])/
const CHANGE_PREFIX = 'Asking to change '

/** A step's words as today's plain words: an old stored label reads as its new one, and the new words stay as they are. */
export function plainStepWords(label: string): string {
  if (Object.hasOwn(OLD_STEP_LABELS, label)) return OLD_STEP_LABELS[label]!
  if (OLD_READ.test(label)) return label.replace(OLD_READ, 'Looking at your ')
  if (label.startsWith(CHANGE_PREFIX)) return `${GETTING_READY}${label.slice(CHANGE_PREFIX.length)}`
  return label
}
