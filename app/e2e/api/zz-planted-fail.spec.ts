// TEMPORARY (codebase health round, CH-09 negative proof): a planted failure in the api leg. Removed in the next commit.
import { expect, test } from '@playwright/test'

test('planted failure, api leg', () => {
  expect('api leg', 'this planted test must fail and turn ci red').toBe('a pass')
})
