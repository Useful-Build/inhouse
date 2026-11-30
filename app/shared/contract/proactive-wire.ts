// Stage 1 M5 (M5-A, N61 and N70): the reduced wire schemas the model is given as `outputFormat.schema` for the triage call
// and a background run's result, built from the zod schemas (findings.ts) the way Today's is (today.ts `reduceSchema`), never
// copied by hand. A file of its own so findings.ts and today.ts need not import each other.
import { z } from 'zod'
import { reduceSchema } from './today.ts'
import { ProactiveRunResultSchema, TriageAnswerSchema } from './findings.ts'

type Json = Record<string, unknown>
/** The wire schema of a background run's result (`outputFormat.schema` of its turn). */
export const proactiveRunWireSchema = (): Json => reduceSchema(z.toJSONSchema(ProactiveRunResultSchema, { target: 'draft-7', io: 'input' }) as Json)
/** The wire schema of the triage call's answer. */
export const triageWireSchema = (): Json => reduceSchema(z.toJSONSchema(TriageAnswerSchema, { target: 'draft-7', io: 'input' }) as Json)
