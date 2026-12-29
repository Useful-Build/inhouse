// The speech model's files in R2. The release's copy step puts them there; this only reads them.
import { DICTATION_MODEL_VERSION, type ModelFileName } from '../../shared/dictation/model.ts'
import { dictationModelKey } from '../db/r2-keys.ts'

export interface DictationModelStore {
  /** The file's bytes, or only `range` of them. Null when the file was never copied to this account. */
  read(file: ModelFileName, range?: { offset: number; length: number }): Promise<ReadableStream | null>
}

export const dictationModelStore = ({ bucket }: { bucket: Pick<R2Bucket, 'get'> }): DictationModelStore => ({
  read: async (file, range) => (await bucket.get(dictationModelKey(DICTATION_MODEL_VERSION, file), range ? { range } : undefined))?.body ?? null,
})
