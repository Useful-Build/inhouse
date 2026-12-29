// High-signal taint tokenizer and candidate extractors shared across the fetch check and tool-argument leak guard, and the
// addresses a record holds.
export { linkKey, recordAddresses } from './addresses.ts'
export {
  addressTokens,
  extractArgCandidates,
  extractTokens,
  extractUrlTokens,
  FILE_TAINT_MAX_TOKENS,
  isTextLikeContentType,
  MAX_ARG_CANDIDATES,
  MAX_SCAN_BYTES,
  resultTokens,
  TAINT_MAX_TOKENS_PER_RESULT,
  TaintOverflowError,
  type CaptureTaint,
  type TaintSource,
} from './tokens.ts'
