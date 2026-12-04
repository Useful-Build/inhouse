// Re-exported from `shared/taint/` (Stage 1 M4-L, N49) so existing egress callers keep their import path.
export {
  decodePercentTwoRounds,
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
} from '../../shared/taint/index.ts'
