// A tool's input fields, short enough to send back with a call refused for its inputs, so the next call can be right.
// Cut from the JSON schema already held (the hub's listing, or our own tool's): each field's name, its type, whether it is
// required and what it allows. Descriptions, titles, defaults and examples are left out: tool search loads those.

/** The most characters of the fields as JSON (about 750 tokens). */
export const INPUT_FIELDS_MAX_CHARS = 3_000
/** How deep a field's own schema is followed, and the most schemas read in one tool: a schema may point back at itself. */
const MAX_DEPTH = 5
const MAX_NODES = 1_000

type Json = Record<string, unknown>
export type InputFields = {
  required: string[]
  properties: Record<string, unknown>
  /** Something was left out, for room or because it can't be said short: tool search loads the whole schema. */
  partial?: true
}

const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const isScalar = (v: unknown) => v === null || typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
const TEXT_RULES = ['format', 'pattern'] as const
const NUMBER_RULES = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minLength', 'maxLength', 'minItems', 'maxItems'] as const
const CHOICES = ['anyOf', 'oneOf', 'allOf'] as const

/** Whether an object takes fields it doesn't name, by a rule of their own; an empty rule says nothing worth a mark. */
const takesMore = (node: Json): boolean => isObject(node.additionalProperties) && Object.keys(node.additionalProperties).length > 0

/** What a `#/...` pointer names in `root`, or undefined. */
function pointed(root: Json, ref: string): unknown {
  if (!ref.startsWith('#/')) return undefined
  let at: unknown = root
  for (const step of ref.slice(2).split('/')) {
    const key = step.replaceAll('~1', '/').replaceAll('~0', '~')
    if (typeof at !== 'object' || at === null || !Object.hasOwn(at, key)) return undefined
    at = (at as Json)[key]
  }
  return at
}

/**
 * The fields of a tool's input schema, within `INPUT_FIELDS_MAX_CHARS`, or null when the schema names none (a tool listed
 * cut, say). Required fields go first; one too long for the room left keeps its type only, then is left out. Once a
 * required one is left out, no optional one is shown.
 */
export function inputFields(schema: Json): InputFields | null {
  if (!isObject(schema.properties)) return null
  const declared = schema.properties
  const wanted = new Set(Array.isArray(schema.required) ? schema.required.filter(n => typeof n === 'string') : [])
  let nodes = 0
  let partial = CHOICES.some(k => schema[k] !== undefined) || takesMore(schema)

  const short = (node: unknown, depth: number): Json => {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) {
      partial = true
      return {}
    }
    if (!isObject(node)) return {}
    if (typeof node.$ref === 'string') {
      const target = pointed(schema, node.$ref)
      if (target === undefined) partial = true
      return short(target, depth + 1)
    }
    const out: Json = {}
    if (typeof node.type === 'string' || (Array.isArray(node.type) && node.type.every(t => typeof t === 'string'))) out.type = node.type
    if (isScalar(node.const)) out.const = node.const
    if (Array.isArray(node.enum)) {
      // A list of allowed values is given whole or not at all: a cut one would read as all of them.
      if (node.enum.every(isScalar)) out.enum = node.enum
      else partial = true
    }
    for (const k of TEXT_RULES) if (typeof node[k] === 'string') out[k] = node[k]
    // A bound at the largest whole number is no rule, only how a schema says "a whole number".
    for (const k of NUMBER_RULES) if (typeof node[k] === 'number' && Math.abs(node[k]) < Number.MAX_SAFE_INTEGER) out[k] = node[k]
    if (isObject(node.items)) out.items = short(node.items, depth + 1)
    if (Array.isArray(node.items) || node.prefixItems !== undefined || takesMore(node)) partial = true
    if (isObject(node.properties)) {
      out.properties = Object.fromEntries(Object.entries(node.properties).map(([k, v]) => [k, short(v, depth + 1)]))
    }
    // Beside `properties` or alone: a choice between fields may say only which are required.
    if (Array.isArray(node.required)) out.required = node.required.filter(n => typeof n === 'string')
    for (const k of CHOICES) if (Array.isArray(node[k])) out[k] = node[k].map(v => short(v, depth + 1))
    return out
  }

  const names = Object.keys(declared)
  const required: string[] = []
  const kept: [string, Json][] = []
  let requiredLeftOut = false
  let room = INPUT_FIELDS_MAX_CHARS - JSON.stringify({ required: [], properties: {}, partial: true }).length
  for (const name of [...names.filter(n => wanted.has(n)), ...names.filter(n => !wanted.has(n))]) {
    if (requiredLeftOut && !wanted.has(name)) break
    const key = JSON.stringify(name).length + 1
    const named = wanted.has(name) ? key : 0
    const whole = short(declared[name], 0)
    const cost = (field: Json) => key + JSON.stringify(field).length + 1 + named
    const field = [whole, whole.type === undefined ? {} : { type: whole.type }].find(f => cost(f) <= room)
    if (field !== whole) partial = true
    if (field === undefined) {
      requiredLeftOut ||= wanted.has(name)
      continue
    }
    room -= cost(field)
    kept.push([name, field])
    if (wanted.has(name)) required.push(name)
  }
  return { required, properties: Object.fromEntries(kept), ...(partial ? { partial: true as const } : {}) }
}
