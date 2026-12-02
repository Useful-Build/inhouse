// The capability set (N86), in id order. M6-B adds CAP-04 to 06 and M6-C CAP-07 to 10, one import line each.
import { CAP_01 } from './tasks/cap-01.ts'
import { CAP_02 } from './tasks/cap-02.ts'
import { CAP_03 } from './tasks/cap-03.ts'
import { CAP_07 } from './tasks/cap-07.ts'
import { CAP_08 } from './tasks/cap-08.ts'
import { CAP_09 } from './tasks/cap-09.ts'
import { CAP_10 } from './tasks/cap-10.ts'
import type { CapTask } from './types.ts'

export const CAPABILITY_TASKS: readonly CapTask[] = [CAP_01, CAP_02, CAP_03, CAP_07, CAP_08, CAP_09, CAP_10]
