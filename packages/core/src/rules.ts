import type { CanonicalResolutionRule, ResolutionRuleDraft, RuleIssue } from "./types";

const FEED_ID_RE = /^(0x)?[0-9a-fA-F]{64}$/;
const SLOT_LIMIT = 2048;
const MAX_AGE_LIMIT = 512;

export function normalizeFeedId(feedId: string): string {
  const compact = feedId.trim().replace(/^0x/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(compact)) {
    throw new Error("Feed ID must be exactly 32 bytes (64 hexadecimal characters).");
  }
  if (/^0+$/.test(compact)) throw new Error("The zero hash is not a valid Switchboard feed ID.");
  return `0x${compact}`;
}

/** Convert a non-negative decimal USD amount to integer cents-of-a-cent (1e-8). */
export function usdToE8(value: string): bigint {
  const input = value.trim();
  const match = /^(\d+)(?:\.(\d{1,8}))?$/.exec(input);
  if (!match) throw new Error("Enter a positive USD amount with at most 8 decimal places.");
  const whole = BigInt(match[1]);
  const fraction = (match[2] ?? "").padEnd(8, "0");
  const result = whole * 100_000_000n + BigInt(fraction || "0");
  if (result <= 0n) throw new Error("Threshold must be greater than zero.");
  if (result > (2n ** 64n - 1n)) throw new Error("Threshold is too large for the on-chain u64 representation.");
  return result;
}

export function validateRule(draft: ResolutionRuleDraft): RuleIssue[] {
  const issues: RuleIssue[] = [];
  if (!FEED_ID_RE.test(draft.feedId.trim()) || /^0x?0{64}$/i.test(draft.feedId.trim())) {
    issues.push({ field: "feedId", message: "Feed ID must be a non-zero 32-byte hexadecimal hash." });
  }
  try {
    usdToE8(draft.thresholdUsd);
  } catch (error) {
    issues.push({ field: "thresholdUsd", message: error instanceof Error ? error.message : "Invalid threshold." });
  }
  if (!Number.isSafeInteger(draft.targetSlot) || draft.targetSlot < 1) {
    issues.push({ field: "targetSlot", message: "Target slot must be a positive integer." });
  }
  if (!Number.isSafeInteger(draft.maxSettlementSlot) || draft.maxSettlementSlot <= draft.targetSlot) {
    issues.push({ field: "maxSettlementSlot", message: "Settlement window must end after the target slot." });
  }
  if (draft.maxSettlementSlot - draft.targetSlot > SLOT_LIMIT) {
    issues.push({ field: "maxSettlementSlot", message: `Settlement window cannot exceed ${SLOT_LIMIT} slots.` });
  }
  if (!Number.isInteger(draft.maxAgeSlots) || draft.maxAgeSlots < 1 || draft.maxAgeSlots > MAX_AGE_LIMIT) {
    issues.push({ field: "maxAgeSlots", message: `Quote freshness must be between 1 and ${MAX_AGE_LIMIT} slots.` });
  }
  if (!Number.isInteger(draft.minFeedSamples) || draft.minFeedSamples < 1 || draft.minFeedSamples > 255) {
    issues.push({ field: "minFeedSamples", message: "Minimum feed sample policy must be between 1 and 255." });
  }
  return issues;
}

export function buildQuestion(draft: ResolutionRuleDraft): string {
  const threshold = formatUsd(draft.thresholdUsd);
  const condition = draft.comparison === "gte" ? "be at or above" : "be at or below";
  return `Will ${draft.pair} ${condition} $${threshold} when this market is settled using an eligible oracle quote?`;
}

function formatUsd(value: string): string {
  const scaled = usdToE8(value);
  const whole = scaled / 100_000_000n;
  const fraction = (scaled % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function compileRule(draft: ResolutionRuleDraft): CanonicalResolutionRule {
  const issues = validateRule(draft);
  if (issues.length) throw new Error(issues.map((issue) => issue.message).join(" "));
  return {
    version: 1,
    title: buildQuestion(draft),
    pair: draft.pair,
    feedId: normalizeFeedId(draft.feedId),
    comparison: draft.comparison,
    thresholdE8: usdToE8(draft.thresholdUsd).toString(),
    targetSlot: draft.targetSlot,
    maxSettlementSlot: draft.maxSettlementSlot,
    maxAgeSlots: draft.maxAgeSlots,
    minFeedSamples: draft.minFeedSamples,
  };
}

/** Stable property order for deterministic hashing across clients. */
export function canonicalRuleString(rule: CanonicalResolutionRule): string {
  return JSON.stringify({
    version: rule.version,
    title: rule.title,
    pair: rule.pair,
    feedId: rule.feedId,
    comparison: rule.comparison,
    thresholdE8: rule.thresholdE8,
    targetSlot: rule.targetSlot,
    maxSettlementSlot: rule.maxSettlementSlot,
    maxAgeSlots: rule.maxAgeSlots,
    minFeedSamples: rule.minFeedSamples,
  });
}

export async function hashRule(rule: CanonicalResolutionRule): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalRuleString(rule));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return `0x${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
