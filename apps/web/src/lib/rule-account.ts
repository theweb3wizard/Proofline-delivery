import { Buffer } from "buffer";
import { Connection, PublicKey } from "@solana/web3.js";
import type { AssetPair, ComparisonOperator } from "@proofline/core";

export const RESOLUTION_RULE_LEN = 241;

export interface OnChainResolutionRule {
  address: PublicKey;
  market: PublicKey;
  creator: PublicKey;
  marketId: bigint;
  pair: AssetPair;
  feedId: string; // 0x-prefixed 64-hex
  thresholdE8: bigint;
  comparison: ComparisonOperator;
  marketEndTs: bigint;
  targetSlot: bigint;
  maxSettlementSlot: bigint;
  maxAgeSlots: number;
  minFeedSamples: number;
  ruleHash: string; // 0x-prefixed 64-hex
  settled: boolean;
  settledValueE8: bigint;
  settledSlot: bigint;
  settledAt: bigint;
  winningSide: 0 | 1 | 2; // 0=unresolved, 1=YES, 2=NO
  settledBy: PublicKey;
  authorityBump: number;
  bump: number;
}

function decodePair(byte: number): AssetPair {
  if (byte === 1) return "BTC/USD";
  if (byte === 2) return "ETH/USD";
  return "SOL/USD";
}

export function decodeResolutionRule(address: PublicKey, data: Buffer): OnChainResolutionRule {
  if (data.length < RESOLUTION_RULE_LEN) {
    throw new Error(`Invalid ResolutionRule account size: ${data.length} bytes (expected ${RESOLUTION_RULE_LEN}).`);
  }

  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let offset = 8; // Skip 8-byte Anchor account discriminator
  const market = new PublicKey(data.subarray(offset, offset + 32));
  offset += 32;
  const creator = new PublicKey(data.subarray(offset, offset + 32));
  offset += 32;
  const marketId = dv.getBigUint64(offset, true);
  offset += 8;
  const pair = decodePair(data.readUInt8(offset));
  offset += 1;
  const feedId = `0x${data.subarray(offset, offset + 32).toString("hex")}`;
  offset += 32;
  const thresholdE8 = dv.getBigUint64(offset, true);
  offset += 8;
  const comparisonByte = data.readUInt8(offset);
  offset += 1;
  const comparison: ComparisonOperator = comparisonByte === 0 ? "gte" : "lte";
  const marketEndTs = dv.getBigInt64(offset, true);
  offset += 8;
  const targetSlot = dv.getBigUint64(offset, true);
  offset += 8;
  const maxSettlementSlot = dv.getBigUint64(offset, true);
  offset += 8;
  const maxAgeSlots = data.readUInt16LE(offset);
  offset += 2;
  const minFeedSamples = data.readUInt8(offset);
  offset += 1;
  const ruleHash = `0x${data.subarray(offset, offset + 32).toString("hex")}`;
  offset += 32;
  const settled = data.readUInt8(offset) === 1;
  offset += 1;
  const settledValueE8 = dv.getBigUint64(offset, true);
  offset += 8;
  const settledSlot = dv.getBigUint64(offset, true);
  offset += 8;
  const settledAt = dv.getBigInt64(offset, true);
  offset += 8;
  const winningSide = data.readUInt8(offset) as 0 | 1 | 2;
  offset += 1;
  const settledBy = new PublicKey(data.subarray(offset, offset + 32));
  offset += 32;
  const authorityBump = data.readUInt8(offset);
  offset += 1;
  const bump = data.readUInt8(offset);

  return {
    address,
    market,
    creator,
    marketId,
    pair,
    feedId,
    thresholdE8,
    comparison,
    marketEndTs,
    targetSlot,
    maxSettlementSlot,
    maxAgeSlots,
    minFeedSamples,
    ruleHash,
    settled,
    settledValueE8,
    settledSlot,
    settledAt,
    winningSide,
    settledBy,
    authorityBump,
    bump,
  };
}

export async function fetchAllProoflineRules(
  connection: Connection,
  prooflineProgramId: PublicKey,
): Promise<OnChainResolutionRule[]> {
  const accounts = await connection.getProgramAccounts(prooflineProgramId, {
    commitment: "confirmed",
    filters: [{ dataSize: RESOLUTION_RULE_LEN }],
  });

  return accounts
    .map((entry) => {
      try {
        return decodeResolutionRule(entry.pubkey, Buffer.from(entry.account.data));
      } catch {
        return null;
      }
    })
    .filter((item): item is OnChainResolutionRule => item !== null)
    .sort((a, b) => Number(b.marketId - a.marketId));
}
