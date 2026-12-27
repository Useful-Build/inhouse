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

  it('a choice that says only which fields are required keeps saying it', () => {
    const contact = { type: 'object', oneOf: [{ required: ['id'] }, { required: ['email'] }] }
    expect(inputFields({ properties: { contact } })).toEqual({ required: [], properties: { contact } })
  })

  it.each([
    ['prefixItems', { type: 'array', prefixItems: [{ type: 'string' }] }, { type: 'array' }],
    ['a list of items', { type: 'array', items: [{ type: 'string' }] }, { type: 'array' }],
    ['a rule for fields it does not name', { type: 'object', additionalProperties: { type: 'number' } }, { type: 'object' }],
  ])('says it left something out for %s', (_what, field, shown) => {
    expect(inputFields({ properties: { field } })).toEqual({ required: [], properties: { field: shown }, partial: true })
  })

  it('an open object with no rule for its other fields is whole; a rule at the top is left out and said', () => {
    expect(inputFields({ properties: { args: { type: 'object', additionalProperties: {} } }, additionalProperties: {} })).toEqual({ required: [], properties: { args: { type: 'object' } } })
    expect(inputFields({ properties: {}, additionalProperties: { type: 'string' } })).toEqual({ required: [], properties: {}, partial: true })
  })

  it('a wide field of bare `true` schemas counts against the most read', () => {
    const wide = { anyOf: Array.from({ length: 1_000 }, () => true) }
    // Read past the most: what comes after it is shown empty, and said to be cut.
    expect(inputFields({ properties: { wide, after: { type: 'string' } } })).toEqual({ required: [], properties: { wide: {}, after: {} }, partial: true })
  })

  it('no optional field takes the room of a required one that was left out', () => {
    const name = 'r'.repeat(INPUT_FIELDS_MAX_CHARS)
    expect(inputFields({ properties: { [name]: { type: 'string' }, id: { type: 'string' }, note: { type: 'string' } }, required: [name, 'id'] })).toEqual({ required: ['id'], properties: { id: { type: 'string' } }, partial: true })
  })

  it('says nothing for a schema that names no fields', () => {
    expect(inputFields({ type: 'object' })).toBeNull()
    expect(inputFields({ type: 'object', properties: [] })).toBeNull()
  })

  it('every inhouse tool: every field fits whole', () => {
    for (const { name } of INHOUSE_TOOLS) {
      const schema = z.toJSONSchema(TOOL_HANDLERS.get(name)!.input, { io: 'input' })
      const r = inputFields(schema)!
      expect(Object.keys(r.properties).sort(), name).toEqual(Object.keys(schema.properties ?? {}).sort())
      expect(r.required.toSorted(), name).toEqual((schema.required ?? []).toSorted())
      expect(r.partial, name).toBeUndefined()
    }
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
  test.prop([fc.dictionary(fc.oneof(fc.constantFrom('a', 'b', '__proto__'), fc.string({ maxLength: 300 })), schema, { maxKeys: 60 }), fc.array(fc.constantFrom('a', 'b', 'missing')), fc.boolean()], { numRuns: 25 })(
    'any schema: within the cap, only declared names, required only if declared so, no description, and it says when something is missing',
    (drawn, some, longRequired) => {
      // Half the time every name but each fourth is required and long, so the required ones alone can go over the cap.
      const entries = Object.entries(drawn).map(([n, v], i): [string, unknown] => [longRequired && i % 4 !== 0 ? n + 'r'.repeat(600) : n, v])
      const properties = Object.fromEntries(entries)
      const required: string[] = longRequired ? entries.flatMap(([n], i) => i % 4 !== 0 ? [n] : []) : some
      const r = inputFields({ type: 'object', properties, required })!
      const text = JSON.stringify(r)
      expect(text.length).toBeLessThanOrEqual(INPUT_FIELDS_MAX_CHARS)
      expect(text).not.toContain('SECRET WORDS')
      const names = Object.keys(r.properties)
      for (const n of names) expect(Object.hasOwn(properties, n)).toBe(true)
      expect(r.required.toSorted()).toEqual(names.filter(n => required.includes(n)).toSorted())
      const optional = names.filter(n => !required.includes(n))
      if (required.some(n => Object.hasOwn(properties, n) && !names.includes(n))) expect([optional, r.partial]).toEqual([[], true])
      if (names.length < Object.keys(properties).length) expect(r.partial).toBe(true)
    },
  )
})
