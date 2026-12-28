// What a row's details say an action can be given, from the input schema its server sent: the names alone, and whether
// the server wrote more than the row and those names show.
import { readableText } from '../../../../shared/tool-text'

type Schema = Readonly<Record<string, unknown>>
const isObject = (v: unknown): v is Schema => typeof v === 'object' && v !== null && !Array.isArray(v)
/** A schema with only these says no more than "it takes these inputs". */
const PLAIN = new Set(['type', 'properties', 'required', 'title', '$schema', 'additionalProperties'])
/** The longest description that reads whole on its row. */
const ONE_LINE = 90

/** The inputs' names in the server's order, empty for an action that takes nothing; null when the schema isn't a plain list of them. */
export function inputNames(schema: Schema): string[] | null {
  if (Object.keys(schema).some(k => !PLAIN.has(k))) return null
  return isObject(schema['properties']) ? Object.keys(schema['properties']) : []
}

/** A title that only says the name again, as many servers generate them ("ticketId", "Ticket ID"). */
const letters = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
const sameName = (title: unknown, name: string): boolean => typeof title === 'string' && letters(title) === letters(name)

/** Whether the server's own text holds more than the row and the input names show: a long or marked-up description, or words on an input. */
export function saysMore(description: string, schema: Schema): boolean {
  const text = description.trim()
  if (text.length > ONE_LINE || text.includes('\n') || readableText(text) !== text) return true
  if (inputNames(schema) === null || schema['title'] !== undefined || isObject(schema['additionalProperties'])) return true
  const inputs = isObject(schema['properties']) ? Object.entries(schema['properties']) : []
  return inputs.some(([name, p]) => !isObject(p) || Object.keys(p).some(k => k !== 'type' && k !== 'items' && !(k === 'title' && sameName(p[k], name))) || (p['items'] !== undefined && (!isObject(p['items']) || Object.keys(p['items']).some(k => k !== 'type'))))
}
