import { Buffer } from "buffer";
import { Connection, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import type { MarketAccount, PmAmmClient } from "@pm-amm/sdk";
import { buildQuestion, formatE8 } from "@proofline/core";
import { encodeU64LE } from "./addresses";
import { fetchMarkets, marketState, type MarketState } from "./pm-amm-helpers";
import { fetchAllProoflineRules, type OnChainResolutionRule } from "./rule-account";

export interface ProoflineMarketView {
  rule: OnChainResolutionRule;
  market: MarketAccount | null;
  state: MarketState | null;
  marketAuthorityPda: PublicKey;
  authorityVerified: boolean;
  question: string;
  thresholdFormatted: string;
  hasLiquidity: boolean;
}

export interface WalletBalances {
  sol: number;
  musdc: number;
  yes: number;
  no: number;
}

const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
// sha256("global:resolve_market")[0..8]
const PREDICT_RESOLVE_DISCRIMINATOR = Buffer.from([155, 23, 80, 173, 46, 74, 23, 239]);

export function getAssociatedTokenAddressSync(mint: PublicKey, owner: PublicKey): PublicKey {
  const [ata] = PublicKey.findProgramAddressSync(
    [owner.toBuffer(), TOKEN_PROGRAM_ID.toBuffer(), mint.toBuffer()],
    ASSOCIATED_TOKEN_PROGRAM_ID,
  );
  return ata;
}

export function deriveMarketAuthorityPda(prooflineProgramId: PublicKey, marketId: bigint): PublicKey {
  const [pda] = PublicKey.findProgramAddressSync(
    [Buffer.from("market-authority"), encodeU64LE(marketId)],
    prooflineProgramId,
  );
  return pda;
}

export async function fetchAllProoflineMarkets(
  connection: Connection,
  prooflineProgramId: PublicKey,
  predictClient: PmAmmClient,
): Promise<ProoflineMarketView[]> {
  const rules = await fetchAllProoflineRules(connection, prooflineProgramId);
  if (rules.length === 0) return [];

  const marketPdas = rules.map((r) => r.market);
  const marketAccounts = await fetchMarkets(predictClient, marketPdas);
  const now = Math.floor(Date.now() / 1000);

  return rules.map((rule, idx) => {
    const market = marketAccounts[idx] ?? null;
    const marketAuthorityPda = deriveMarketAuthorityPda(prooflineProgramId, rule.marketId);
    const authorityVerified = market ? market.authority.equals(marketAuthorityPda) : false;
    const state = market ? marketState(market, now) : null;
    const thresholdFormatted = formatE8(rule.thresholdE8.toString());
    const question = buildQuestion({
      pair: "SOL/USD",
      feedId: rule.feedId,
      comparison: rule.comparison,
      thresholdUsd: thresholdFormatted,
      targetSlot: Number(rule.targetSlot),
      maxSettlementSlot: Number(rule.maxSettlementSlot),
      maxAgeSlots: rule.maxAgeSlots,
      minFeedSamples: rule.minFeedSamples,
    });
    const hasLiquidity = state ? state.lEff > 0 : false;

    return {
      rule,
      market,
      state,
      marketAuthorityPda,
      authorityVerified,
      question,
      thresholdFormatted,
      hasLiquidity,
    };
  });
}

export async function fetchWalletBalances(
  connection: Connection,
  owner: PublicKey,
  collateralMint: PublicKey,
  yesMint?: PublicKey,
  noMint?: PublicKey,
): Promise<WalletBalances> {
  const solLamports = await connection.getBalance(owner, "confirmed");
  const atas = [getAssociatedTokenAddressSync(collateralMint, owner)];
  if (yesMint) atas.push(getAssociatedTokenAddressSync(yesMint, owner));
  if (noMint) atas.push(getAssociatedTokenAddressSync(noMint, owner));

  const infos = await connection.getMultipleParsedAccounts(atas, { commitment: "confirmed" });

  const readUiAmount = (index: number): number => {
    const acc = infos.value[index];
    if (!acc || !("parsed" in acc.data)) return 0;
    const parsed = acc.data.parsed as { info?: { tokenAmount?: { uiAmount?: number | null } } };
    return parsed?.info?.tokenAmount?.uiAmount ?? 0;
  };

  return {
    sol: solLamports / 1e9,
    musdc: readUiAmount(0),
    yes: yesMint ? readUiAmount(1) : 0,
    no: noMint ? readUiAmount(yesMint ? 2 : 1) : 0,
  };
}

/**
 * Simulates calling PREDICT's `resolve_market` directly from the creator wallet.
 * Because `market.authority` is the Proofline PDA, PREDICT must reject this with
 * an Unauthorized error.
 */
export async function simulateCreatorResolveFailure(
  connection: Connection,
  predictProgramId: PublicKey,
  creator: PublicKey,
  marketPda: PublicKey,
): Promise<{ rejected: boolean; logs: string[]; errorSummary: string }> {
  const ix = new TransactionInstruction({
    programId: predictProgramId,
    keys: [
      { pubkey: creator, isSigner: true, isWritable: false },
      { pubkey: marketPda, isSigner: false, isWritable: true },
    ],
    data: Buffer.concat([PREDICT_RESOLVE_DISCRIMINATOR, Buffer.from([0])]), // Side::Yes = 0
  });

  const tx = new Transaction().add(ix);
  const { blockhash } = await connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer = creator;

  const sim = await connection.simulateTransaction(tx, undefined, false);
  const err = sim.value.err;
  return {
    rejected: err !== null,
    logs: sim.value.logs ?? [],
    errorSummary: err ? JSON.stringify(err) : "Unexpectedly succeeded",
  };
}
