import * as sb from "@switchboard-xyz/on-demand";
import { CrossbarClient } from "@switchboard-xyz/common";
import type {
  Connection,
  PublicKey,
  Transaction,
  TransactionInstruction,
  VersionedTransaction,
} from "@solana/web3.js";
import { buildSettleMarketInstruction } from "./controller";

export function getSwitchboardFeedId(): string {
  const feedId = process.env.NEXT_PUBLIC_SWITCHBOARD_FEED_ID;
  if (!feedId) throw new Error("NEXT_PUBLIC_SWITCHBOARD_FEED_ID is not configured.");
  const normalized = feedId.toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{64}$/.test(normalized)) throw new Error("Switchboard feed ID must be 32-byte hex.");
  return `0x${normalized}`;
}

/** Minimal browser-wallet surface required by Anchor/Switchboard. */
export interface ProoflineWallet {
  publicKey: PublicKey;
  signTransaction<T extends Transaction | VersionedTransaction>(transaction: T): Promise<T>;
}

export interface SettlementInstructionBundle {
  queue: PublicKey;
  quoteAccount: PublicKey;
  instructions: TransactionInstruction[];
}

/**
 * Build Switchboard's managed quote update instructions and append Proofline's
 * settlement instruction. The instructions must be submitted atomically in
 * this order. This uses the current managed-update API, not legacy PullFeed.
 */
export async function buildSettlementInstructionBundle(args: {
  connection: Connection;
  wallet: ProoflineWallet;
  creator: PublicKey;
  marketId: bigint;
}): Promise<SettlementInstructionBundle> {
  const feedId = getSwitchboardFeedId();
  const anchorProgram = await sb.AnchorUtils.loadProgramFromConnection(
    args.connection,
    args.wallet as Parameters<typeof sb.AnchorUtils.loadProgramFromConnection>[1],
  );
  const crossbar = CrossbarClient.default();
  const queue = await sb.Queue.loadDefault(anchorProgram);
  const [quoteAccount] = sb.OracleQuote.getCanonicalPubkey(queue.pubkey, [feedId]);

  const updateInstructions = await queue.fetchManagedUpdateIxs(crossbar, [feedId], {
    numSignatures: 3,
    variableOverrides: {},
    payer: args.wallet.publicKey,
  });

  const settleInstruction = buildSettleMarketInstruction({
    settler: args.wallet.publicKey,
    creator: args.creator,
    marketId: args.marketId,
    queue: queue.pubkey,
    quoteAccount,
  });

  return {
    queue: queue.pubkey,
    quoteAccount,
    instructions: [...updateInstructions, settleInstruction],
  };
}
