import { Buffer } from "buffer";
import {
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  SYSVAR_RENT_PUBKEY,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import { compileRule, usdToE8, type AssetPair, type ResolutionRuleDraft } from "@proofline/core";
import { deriveProoflineMarketAddresses, encodeU64LE } from "./addresses";

// Anchor discriminators: sha256("global:<instruction>")[0..8].
const CREATE_MARKET_DISCRIMINATOR = Buffer.from([103, 226, 97, 235, 200, 188, 251, 254]);
const SETTLE_MARKET_DISCRIMINATOR = Buffer.from([193, 153, 95, 216, 166, 6, 144, 217]);
const DEFAULT_AUTHORITY_FUNDING_LAMPORTS = 100_000_000n; // 0.1 SOL (covers rent + 0.01 SOL settler bounty; excess refunded)

const DEFAULT_PYTH_FEED_IDS: Record<AssetPair, string> = {
  "SOL/USD": "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d",
  "BTC/USD": "e62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43",
  "ETH/USD": "ff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace",
};

export function getApprovedFeedForPair(pair: AssetPair): string {
  const raw =
    pair === "SOL/USD"
      ? process.env.NEXT_PUBLIC_SWITCHBOARD_FEED_ID
      : pair === "BTC/USD"
        ? process.env.NEXT_PUBLIC_SWITCHBOARD_BTC_FEED_ID
        : process.env.NEXT_PUBLIC_SWITCHBOARD_ETH_FEED_ID;
  const cleaned = raw?.trim().replace(/^0x/i, "").toLowerCase();
  return cleaned || DEFAULT_PYTH_FEED_IDS[pair];
}

function pairTag(pair: AssetPair): number {
  if (pair === "SOL/USD") return 0;
  if (pair === "BTC/USD") return 1;
  return 2;
}

function encodeI64LE(value: bigint | number): Buffer {
  const n = BigInt(value);
  if (n < -(2n ** 63n) || n > (2n ** 63n - 1n)) throw new RangeError("Value is outside i64 range.");
  const bytes = Buffer.alloc(8);
  new DataView(bytes.buffer, bytes.byteOffset, 8).setBigInt64(0, n, true);
  return bytes;
}

function encodeU16LE(value: number): Buffer {
  if (!Number.isInteger(value) || value < 0 || value > 65_535) throw new RangeError("Value is outside u16 range.");
  const bytes = Buffer.alloc(2);
  bytes.writeUInt16LE(value);
  return bytes;
}

function encodeString(value: string): Buffer {
  const bytes = Buffer.from(value, "utf8");
  if (bytes.length > 64 || bytes.length === 0) throw new Error("Market name must contain 1–64 UTF-8 bytes.");
  const prefix = Buffer.alloc(4);
  prefix.writeUInt32LE(bytes.length);
  return Buffer.concat([prefix, bytes]);
}

function parseFeedId(feedId: string): Buffer {
  const normalized = feedId.trim().replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]{64}$/.test(normalized)) throw new Error("Switchboard feed ID must be exactly 32 bytes of hex.");
  return Buffer.from(normalized, "hex");
}

export interface CreateControllerMarketInput {
  creator: PublicKey;
  marketId: bigint;
  endTs: bigint;
  name: string;
  rule: ResolutionRuleDraft;
  authorityFundingLamports?: bigint;
}

/**
 * Build Proofline `create_market` instruction using the exact account and
 * Borsh argument order defined in onchain/programs/proofline/src/lib.rs.
 */
export function buildCreateMarketInstruction(input: CreateControllerMarketInput): TransactionInstruction {
  const compiled = compileRule(input.rule);
  const approvedFeedId = getApprovedFeedForPair(compiled.pair);
  if (!approvedFeedId || parseFeedId(compiled.feedId).toString("hex") !== approvedFeedId) {
    throw new Error(`Feed ID for ${compiled.pair} must match the pinned Switchboard feed.`);
  }
  const addresses = deriveProoflineMarketAddresses(input.marketId);
  const funding = input.authorityFundingLamports ?? DEFAULT_AUTHORITY_FUNDING_LAMPORTS;

  const comparisonTag = compiled.comparison === "gte" ? 0 : 1;
  const data = Buffer.concat([
    CREATE_MARKET_DISCRIMINATOR,
    encodeU64LE(input.marketId),
    encodeI64LE(input.endTs),
    encodeString(input.name),
    Buffer.from([pairTag(compiled.pair)]),
    parseFeedId(compiled.feedId),
    encodeU64LE(usdToE8(input.rule.thresholdUsd)),
    Buffer.from([comparisonTag]),
    encodeU64LE(compiled.targetSlot),
    encodeU64LE(compiled.maxSettlementSlot),
    encodeU16LE(compiled.maxAgeSlots),
    Buffer.from([compiled.minFeedSamples]),
    encodeU64LE(funding),
  ]);

  return new TransactionInstruction({
    programId: addresses.prooflineProgramId,
    keys: [
      { pubkey: input.creator, isSigner: true, isWritable: true },
      { pubkey: addresses.marketAuthority, isSigner: false, isWritable: true },
      { pubkey: addresses.market, isSigner: false, isWritable: true },
      { pubkey: addresses.yesMint, isSigner: false, isWritable: true },
      { pubkey: addresses.noMint, isSigner: false, isWritable: true },
      { pubkey: addresses.marketVault, isSigner: false, isWritable: true },
      { pubkey: addresses.yesMetadata, isSigner: false, isWritable: true },
      { pubkey: addresses.noMetadata, isSigner: false, isWritable: true },
      { pubkey: addresses.collateralMint, isSigner: false, isWritable: false },
      { pubkey: addresses.predictProgramId, isSigner: false, isWritable: false },
      { pubkey: addresses.tokenMetadataProgram, isSigner: false, isWritable: false },
      { pubkey: addresses.tokenProgram, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: addresses.rule, isSigner: false, isWritable: true },
    ],
    data,
  });
}

export interface SettleControllerMarketInput {
  settler: PublicKey;
  creator: PublicKey;
  marketId: bigint;
  priceUpdate: PublicKey;
}

/** Build permissionless Proofline `settle_market`; settler receives 0.01 SOL bounty. */
export function buildSettleMarketInstruction(input: SettleControllerMarketInput): TransactionInstruction {
  const addresses = deriveProoflineMarketAddresses(input.marketId);
  return new TransactionInstruction({
    programId: addresses.prooflineProgramId,
    keys: [
      { pubkey: input.settler, isSigner: true, isWritable: true },
      { pubkey: addresses.market, isSigner: false, isWritable: true },
      { pubkey: addresses.rule, isSigner: false, isWritable: true },
      { pubkey: input.creator, isSigner: false, isWritable: true },
      { pubkey: addresses.marketAuthority, isSigner: false, isWritable: true },
      { pubkey: addresses.predictProgramId, isSigner: false, isWritable: false },
      { pubkey: input.priceUpdate, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: SETTLE_MARKET_DISCRIMINATOR,
  });
}

export { DEFAULT_AUTHORITY_FUNDING_LAMPORTS };
