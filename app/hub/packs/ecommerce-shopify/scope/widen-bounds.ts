// Code mode sends its own `query:` filter, and Shopify reads a processed_at or updated_at bound in it to the minute
// (a bound of 01:52:41 reads as 01:52:00 and drops an order at 01:52:32). The six tools send whole-minute bounds
// themselves (search.ts `rangeClause`); a script's bound goes through here after the field check, so a bound off the
// minute only ever widens the search: `>=` rounded down, `<` rounded up. A script that needs the exact instant filters
// the rows itself. A query with no off-minute bound is returned as it came, byte for byte.
import { Kind, parse, print, visit, type ValueNode } from 'graphql'
import { QUERY_INSTANT, type Clause } from '../documents'
import { buildQuery, minuteBound } from '../search'
import { parseSearchQuery, type SearchRoot } from './search-query'

/** `query` with its off-minute range bounds widened, or `query` itself when none is. Not for a query the grammar refuses. */
export function widenQuery(root: SearchRoot, query: string): string {
  const clauses = parseSearchQuery(root, query)
  if (clauses === null) return query
  let changed = false
  const widened: Clause[] = []
  for (const c of clauses) {
    if (c.kind !== 'range') {
      widened.push(c)
      continue
    }
    const ms = Date.parse(c.at)
    const bound = minuteBound(c.op, ms)
    if (bound === ms) {
      widened.push(c)
      continue
    }
    changed = true
    const at = new Date(bound).toISOString().replace(/\.\d{3}Z$/, 'Z')
    // A `<` bound whose ceiling is past the last instant a query can hold narrows nothing: it is left out.
    if (QUERY_INSTANT.test(at)) widened.push({ ...c, at })
    else if (c.op === '>=') throw new Error('search: instant out of range')
  }
  if (!changed) return query
  return buildQuery(widened) ?? ''
}

const ROOTS: readonly string[] = ['orders', 'products', 'productVariants']

/**
 * The document and variables with every root `query` argument widened, wherever it comes from: a literal, a variable's
 * value or a variable's default. Only for a pair that passed `checkShopifyFields`.
 */
export function widenSearchBounds(document: string, variables: Record<string, unknown> | undefined): { document: string; variables: Record<string, unknown> | undefined } {
  const vars = variables === undefined ? undefined : { ...variables }
  // A variable the call gave no value takes its default, a literal in the operation's own definition.
  const defaulted = new Map<string, SearchRoot>()
  let edited = false
  const widenValue = (root: SearchRoot, v: ValueNode): ValueNode => {
    if (v.kind === Kind.STRING) {
      const q = widenQuery(root, v.value)
      if (q === v.value) return v
      edited = true
      return { ...v, value: q, block: false }
    }
    if (v.kind === Kind.VARIABLE) {
      const given = vars?.[v.name.value]
      if (typeof given === 'string') vars![v.name.value] = widenQuery(root, given)
      else if (given === undefined) defaulted.set(v.name.value, root)
    }
    return v
  }
  let ast = visit(parse(document, { noLocation: true }), {
    Field(node) {
      if (!ROOTS.includes(node.name.value)) return undefined
      const root = node.name.value as SearchRoot
      return { ...node, arguments: node.arguments?.map(a => (a.name.value === 'query' ? { ...a, value: widenValue(root, a.value) } : a)) }
    },
  })
  if (defaulted.size > 0) {
    ast = visit(ast, {
      VariableDefinition(node) {
        const root = defaulted.get(node.variable.name.value)
        return root === undefined || node.defaultValue === undefined ? undefined : { ...node, defaultValue: widenValue(root, node.defaultValue) }
      },
    })
  }
  return { document: edited ? print(ast) : document, variables: vars }
}
