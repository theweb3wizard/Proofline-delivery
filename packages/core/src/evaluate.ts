import type { CanonicalResolutionRule, EvaluationResult, OracleObservation } from "./types";

const ORACLE_PRECISION = 1_000_000_000_000_000_000n;
const E18_PER_E8 = 10_000_000_000n;

export type EvaluationErrorCode =
  | "FEED_MISMATCH"
  | "QUOTE_BEFORE_TARGET"
  | "QUOTE_AFTER_WINDOW"
  | "QUOTE_FROM_FUTURE"
  | "STALE_QUOTE"
  | "INSUFFICIENT_SAMPLES"
  | "INVALID_ORACLE_VALUE";

export class EvaluationError extends Error {
  constructor(public readonly code: EvaluationErrorCode, message: string) {
    super(message);
    this.name = "EvaluationError";
  }
}

/** Deterministic counterpart of the intended on-chain settlement predicate. */
export function evaluateObservation(
  rule: CanonicalResolutionRule,
  observation: OracleObservation,
): EvaluationResult {
  const feedId = observation.feedId.toLowerCase().startsWith("0x")
    ? observation.feedId.toLowerCase()
    : `0x${observation.feedId.toLowerCase()}`;
  if (feedId !== rule.feedId) throw new EvaluationError("FEED_MISMATCH", "Oracle feed does not match the committed rule.");
  if (!Number.isSafeInteger(observation.signedSlot) || observation.signedSlot < rule.targetSlot) {
    throw new EvaluationError("QUOTE_BEFORE_TARGET", "Oracle quote was signed before the market's target slot.");
  }
  if (observation.signedSlot > rule.maxSettlementSlot) {
    throw new EvaluationError("QUOTE_AFTER_WINDOW", "Oracle quote was signed after the settlement window.");
  }
  if (observation.signedSlot > observation.currentSlot) {
    throw new EvaluationError("QUOTE_FROM_FUTURE", "Oracle quote slot cannot be ahead of the current slot.");
  }
  if (observation.currentSlot - observation.signedSlot > rule.maxAgeSlots) {
    throw new EvaluationError("STALE_QUOTE", "Oracle quote is older than the committed freshness limit.");
  }
  if (observation.minFeedSamples < rule.minFeedSamples) {
    throw new EvaluationError("INSUFFICIENT_SAMPLES", "Oracle feed does not meet the committed minimum sample policy.");
  }
  if (observation.valueE18 <= 0n || observation.valueE18 > (2n ** 127n - 1n)) {
    throw new EvaluationError("INVALID_ORACLE_VALUE", "Oracle price must be a positive, valid fixed-point value.");
  }

  const thresholdE18 = BigInt(rule.thresholdE8) * E18_PER_E8;
  const conditionMet = rule.comparison === "gte"
    ? observation.valueE18 >= thresholdE18
    : observation.valueE18 <= thresholdE18;
  const observedValueE8 = (observation.valueE18 / E18_PER_E8).toString();

  return {
    outcome: conditionMet ? "yes" : "no",
    observedValueE8,
    thresholdE8: rule.thresholdE8,
    comparison: rule.comparison,
    signedSlot: observation.signedSlot,
  };
}

export function formatE8(value: string): string {
  const n = BigInt(value);
  const whole = n / 100_000_000n;
  const fraction = (n % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function oracleValueToE18(decimal: string): bigint {
  const match = /^(\d+)(?:\.(\d{1,18}))?$/.exec(decimal.trim());
  if (!match) throw new Error("Invalid oracle decimal value.");
  return BigInt(match[1]) * ORACLE_PRECISION + BigInt((match[2] ?? "").padEnd(18, "0") || "0");
}
