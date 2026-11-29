// Re-exported from `shared/taint/` (Stage 1 M4-L, N49) so existing egress callers keep their import path.
export {
  decodePercentTwoRounds,
  extractArgCandidates,
  extractArgTokens,
  extractTokens,
  extractUrlTokens,
  isTextLikeContentType,
  MAX_ARG_CANDIDATES,
  resultTokens,
  TAINT_MAX_TOKENS_PER_RESULT,
  TaintOverflowError,
  type CaptureTaint,
  type TaintSource,
} from '../../shared/taint/index.ts'
