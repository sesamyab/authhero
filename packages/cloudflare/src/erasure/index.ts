export { ErasureBlockService } from "./block-service";
export type {
  BlockServiceStatus,
  ClaimDecision,
  ClaimResult,
  ClosePermitResult,
  ConfirmResult,
  DecideResult,
  ErasureBlockServiceOptions,
  ErasureStatus,
  FenceResult,
  InitializeResult,
  IntendResult,
  OpenResult,
  PermitClaim,
  PermitResult,
  PermitSubject,
  Refused,
  SettleClaimResult,
} from "./block-service";
export { verifyJournal } from "./journal";
export type { JournalPosition, JournalProblem, VerifyResult } from "./journal";
export type { BlockStorage, JournalBucket } from "./types";
