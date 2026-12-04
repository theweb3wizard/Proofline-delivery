import { PublicKey, type Connection, type Transaction, type TransactionInstruction, type VersionedTransaction } from "@solana/web3.js";
import { buildSettleMarketInstruction } from "./controller";

const PYTH_FEED_ACCOUNTS: Record<string, string> = {
  // Pyth sponsored PriceUpdateV2 push accounts on Solana Devnet (owned by rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ)
  "0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d": "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE", // SOL/USD
  "0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43": "4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo", // BTC/USD
  "0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace": "4Ruku1Seg5iaUQT9pQmbfR9RB1r4iYWmiZhrh9A2idwo", // ETH/USD
};

export function getSwitchboardFeedId(override?: string): string {
  const feedId =
    override ||
    process.env.NEXT_PUBLIC_SWITCHBOARD_FEED_ID ||
    "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
  const normalized = feedId.toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{64}$/.test(normalized)) throw new Error("Feed ID must be 32-byte hex.");
  return `0x${normalized}`;
}

export function getPythPriceUpdateAccount(feedIdHex: string): PublicKey {
  const normalized = getSwitchboardFeedId(feedIdHex);
  const addr = PYTH_FEED_ACCOUNTS[normalized];
  if (!addr) {
    throw new Error(`No Pyth PriceUpdateV2 account mapped for feed ${normalized}.`);
  }
  return new PublicKey(addr);
}

/** Minimal browser-wallet surface required by Proofline settlement. */
export interface ProoflineWallet {
  publicKey: PublicKey;
  signTransaction<T extends Transaction | VersionedTransaction>(transaction: T): Promise<T>;
}

export interface SettlementInstructionBundle {
  priceUpdate: PublicKey;
  instructions: TransactionInstruction[];
}

/**
 * Build Proofline's permissionless `settle_market` instruction using the live
 * Pyth `PriceUpdateV2` account for the market's committed feed ID.
 */
export async function buildSettlementInstructionBundle(args: {
  connection: Connection;
  wallet: ProoflineWallet;
  creator: PublicKey;
  marketId: bigint;
  feedId?: string;
}): Promise<SettlementInstructionBundle> {
  const feedId = getSwitchboardFeedId(args.feedId);
  const priceUpdate = getPythPriceUpdateAccount(feedId);

  const settleInstruction = buildSettleMarketInstruction({
    settler: args.wallet.publicKey,
    creator: args.creator,
    marketId: args.marketId,
    priceUpdate,
  });

  return {
    priceUpdate,
    instructions: [settleInstruction],
  };
}
