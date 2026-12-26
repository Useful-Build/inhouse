// The scripted store check answers in the shape the check's turn is held to: the CLI refuses a result its output schema
// doesn't take, and the run then ends with no result at all.
import { expect, it } from 'vitest'
import { MorningCheckWireResultSchema } from '../../shared/contract/today.ts'
import { MORNING_CHECK_ANSWER, MORNING_CHECK_OUTAGE_ANSWER } from '../../test/scripted-model/scenarios.ts'

it.each([['answer', MORNING_CHECK_ANSWER], ['outage answer', MORNING_CHECK_OUTAGE_ANSWER]])("the %s fits the check's wire schema", (_, answer) => {
  expect(MorningCheckWireResultSchema.safeParse(answer).error?.issues ?? []).toEqual([])
})
