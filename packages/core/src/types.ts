export type ComparisonOperator = "gte" | "lte";
export type WinningSide = "yes" | "no";
export type AssetPair = "SOL/USD" | "BTC/USD" | "ETH/USD";

/**
 * Canonical rule for the eligible Switchboard-signed quote supplied to the first
 * successful on-chain settlement transaction, within the committed slot window.
 * Prices are represented as decimal strings in the UI and integer fixed-point
 * values in the on-chain program (USD * 1e8).
 */
export interface ResolutionRuleDraft {
  pair: AssetPair;
  feedId: string;
  comparison: ComparisonOperator;
  thresholdUsd: string;
  targetSlot: number;
  maxSettlementSlot: number;
  maxAgeSlots: number;
  minFeedSamples: number;
}

export interface CanonicalResolutionRule extends Omit<ResolutionRuleDraft, "feedId" | "thresholdUsd"> {
  title: string;
  feedId: string; // normalized lowercase 0x-prefixed 32-byte feed hash
  thresholdE8: string; // integer string, USD * 1e8
  version: 1;
}

export interface RuleIssue {
  field: keyof ResolutionRuleDraft;
  message: string;
}

export interface OracleObservation {
  feedId: string;
  signedSlot: number;
  currentSlot: number;
  /** Switchboard PackedFeedInfo::feed_value(), scaled by 1e18. */
  valueE18: bigint;
  minFeedSamples: number;
}

export interface EvaluationResult {
  outcome: WinningSide;
  observedValueE8: string;
  thresholdE8: string;
  comparison: ComparisonOperator;
  signedSlot: number;
}
