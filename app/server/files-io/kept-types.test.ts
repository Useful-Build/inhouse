// U-20: the words name exactly the types the server keeps, in its order. A type added to FILE_CAPS without a name (or a
// name for a type it doesn't keep) fails here.
import { expect, it } from 'vitest'
import { FILE_CAPS } from './caps.ts'
import { KEPT_TYPES } from '../../shared/files/kept-types.ts'

it('KEPT_TYPES is FILE_CAPS.allowedTypes, in order', () => {
  expect(KEPT_TYPES.map(([t]) => t)).toEqual(FILE_CAPS.allowedTypes)
})
