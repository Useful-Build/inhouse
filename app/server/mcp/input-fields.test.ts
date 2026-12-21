// The input fields sent back with a refused call. Ways it can fail, written first:
//  1. a name, a type, a required mark or an allowed value is missing or wrong, so the second call is no better;
//  2. a long schema passes the cap, or one that points back at itself never ends;
//  3. a required field is dropped while an optional one is kept;
//  4. a cut list of allowed values reads as all of them;
//  5. a description, a connected server's free text, comes back with them.
import { describe, expect, it } from 'vitest'
import { fc, test } from '@fast-check/vitest'
import { z } from 'zod'
import { INHOUSE_TOOLS } from './registry.ts'
import { TOOL_HANDLERS } from './tools/index.ts'
import { INPUT_FIELDS_MAX_CHARS, inputFields } from './input-fields.ts'

describe('inputFields', () => {
  it('names each field with its type, its rules and its allowed values, the required first, and no description', () => {
    expect(inputFields({
      type: 'object', $schema: 'x', required: ['query'], additionalProperties: false,
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER, default: 10, description: 'How many.' },
        query: { type: 'string', title: 'Query', description: 'Words.', minLength: 1 },
        types: { type: 'array', items: { type: 'string', enum: ['public', 'private'], description: 'x' } },
        since: { type: ['string', 'null'], format: 'date' },
        page: { type: 'object', properties: { size: { type: 'integer', description: 'x' } }, required: ['size'] },
      },
    })).toEqual({
      required: ['query'],
      properties: {
        query: { type: 'string', minLength: 1 },
        limit: { type: 'integer', minimum: 1 },
        types: { type: 'array', items: { type: 'string', enum: ['public', 'private'] } },
        since: { type: ['string', 'null'], format: 'date' },
        page: { type: 'object', properties: { size: { type: 'integer' } }, required: ['size'] },
      },
    })
  })

  it('follows a pointer to a shared definition, and ends on one that points back at itself', () => {
    expect(inputFields({ properties: { kind: { $ref: '#/$defs/Kind' } }, $defs: { Kind: { enum: ['a', 'b'] } } })).toEqual({ required: [], properties: { kind: { enum: ['a', 'b'] } } })
    const node = { type: 'object', properties: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`n${i}`, { $ref: '#/$defs/Node' }])) }
    const r = inputFields({ properties: { tree: { $ref: '#/$defs/Node' } }, $defs: { Node: node } })!
    expect(r).toEqual({ required: [], properties: { tree: { type: 'object' } }, partial: true })
    expect(inputFields({ properties: { x: { $ref: 'https://example.com/x' } } })).toEqual({ required: [], properties: { x: {} }, partial: true })
  })

  it('a field too long for the room keeps its type, never a cut list of values, and the required come before the rest', () => {
    const long = { type: 'string', enum: Array.from({ length: 400 }, (_, i) => `value_${i}`) }
    expect(inputFields({ properties: { currency: long, id: { type: 'string' } }, required: ['id'] })).toEqual({ required: ['id'], properties: { id: { type: 'string' }, currency: { type: 'string' } }, partial: true })
    const many = Object.fromEntries(Array.from({ length: 400 }, (_, i) => [`optional_${i}`, { type: 'string' }]))
    const r = inputFields({ properties: { ...many, last: { type: 'string' } }, required: ['last'] })!
    expect(Object.keys(r.properties)[0]).toBe('last')
    expect(r).toMatchObject({ required: ['last'], partial: true })
  })

  it('says nothing for a schema that names no fields', () => {
    expect(inputFields({ type: 'object' })).toBeNull()
    expect(inputFields({ type: 'object', properties: [] })).toBeNull()
  })

  it.each(INHOUSE_TOOLS.map(t => t.name))('%s: every field fits whole', name => {
    const schema = z.toJSONSchema(TOOL_HANDLERS.get(name)!.input, { io: 'input' })
    const r = inputFields(schema)!
    expect(Object.keys(r.properties).sort()).toEqual(Object.keys(schema.properties ?? {}).sort())
    expect(r.required.toSorted()).toEqual((schema.required ?? []).toSorted())
    expect(r.partial).toBeUndefined()
  })

  // Schemas as a server might send them: known keys with any value, any depth, any names (`__proto__` too).
  const { schema } = fc.letrec<{ schema: unknown }>(tie => ({
    schema: fc.oneof({ maxDepth: 4 }, fc.jsonValue(), fc.record({
      type: fc.oneof(fc.constantFrom('string', 'object', 'array'), fc.jsonValue()),
      description: fc.constant('SECRET WORDS'),
      enum: fc.oneof(fc.array(fc.string(), { maxLength: 200 }), fc.jsonValue()),
      pattern: fc.string({ maxLength: 4_000 }), $ref: fc.constantFrom('#/properties/a', '#/properties', '#', 'x'),
      items: tie('schema'), anyOf: fc.array(tie('schema'), { maxLength: 3 }),
      properties: fc.dictionary(fc.oneof(fc.constantFrom('a', '__proto__', 'constructor'), fc.string({ maxLength: 300 })), tie('schema'), { maxKeys: 20 }),
      required: fc.array(fc.constantFrom('a', '__proto__', 'b')),
    }, { requiredKeys: [] })),
  }))
  test.prop([fc.dictionary(fc.oneof(fc.constantFrom('a', 'b', '__proto__'), fc.string({ maxLength: 300 })), schema, { maxKeys: 60 }), fc.array(fc.constantFrom('a', 'b', 'missing'))])(
    'any schema: within the cap, only declared names, required only if declared so, no description, and it says when something is missing',
    (properties, required) => {
      const r = inputFields({ type: 'object', properties, required })!
      const text = JSON.stringify(r)
      expect(text.length).toBeLessThanOrEqual(INPUT_FIELDS_MAX_CHARS)
      expect(text).not.toContain('SECRET WORDS')
      const names = Object.keys(r.properties)
      for (const n of names) expect(Object.hasOwn(properties, n)).toBe(true)
      expect(r.required.toSorted()).toEqual(names.filter(n => (required as string[]).includes(n)).toSorted())
      if (names.length < Object.keys(properties).length) expect(r.partial).toBe(true)
    },
  )
})
