import { Connection, PublicKey } from "@solana/web3.js";
import type { AssetPair } from "@proofline/core";

export interface PerpPositionInput {
  pair: AssetPair;
  side: "long" | "short";
  entryPrice: number;
  leverage: number;
  collateralUsd: number;
  maintenanceMarginRatio?: number; // default 0.05 (5%)
}

export interface LiquidationHedgePlan {
  pair: AssetPair;
  side: "long" | "short";
  liquidationPrice: number;
  marginAtRiskUsd: number;
  distanceToLiqPct: number | null;
  comparison: ">=" | "<=";
  recommendedHedgeUsd: number;
  estimatedUnderwriterYieldPct: number;
  plainEnglishSummary: string;
}

export interface DetectedWalletRisk {
  wallet: string;
  source: "on-chain-drift-check" | "position-calculator";
  solBalance: number;
  hasDriftAccount: boolean;
  note: string;
}

const DRIFT_PROGRAM_ID = new PublicKey("dRiftyHA39MWEi3m9aunc5MzRF1JYuBsbn6VPcn33UH");

/**
 * Checks a Solana wallet on-chain for SOL balance and whether a Drift User PDA
 * exists on the configured cluster, returning transparent risk context.
 */
export async function scanWalletPerpContext(
  connection: Connection,
  walletAddress: string,
): Promise<DetectedWalletRisk> {
  const pubkey = new PublicKey(walletAddress.trim());
  const [lamports, driftSubAccount0] = await Promise.all([
    connection.getBalance(pubkey, "confirmed"),
    (async () => {
      const [pda] = PublicKey.findProgramAddressSync(
        [Buffer.from("user"), pubkey.toBuffer(), Buffer.from([0, 0])],
        DRIFT_PROGRAM_ID,
      );
      return connection.getAccountInfo(pda, "confirmed");
    })(),
  ]);

  const hasDriftAccount = driftSubAccount0 !== null && driftSubAccount0.data.length > 0;
  return {
    wallet: pubkey.toBase58(),
    source: hasDriftAccount ? "on-chain-drift-check" : "position-calculator",
    solBalance: lamports / 1e9,
    hasDriftAccount,
    note: hasDriftAccount
      ? "Drift user account detected on-chain. Review or adjust your position parameters below."
      : "No Drift account on devnet for this wallet — using live spot price + position calculator.",
  };
}

/**
 * Computes exact liquidation price and two-sided terminal digital hedge terms:
 * - Protection Buyer pays `hedgeCost` for `marginAtRiskUsd` payout if price finishes past liq.
 * - Underwriter earns yield if price stays safe at expiry.
 */
export function computeLiquidationHedgePlan(
  input: PerpPositionInput,
  liveSpot?: number,
): LiquidationHedgePlan {
  const mmr = input.maintenanceMarginRatio ?? 0.05;
  const lev = Math.max(1.1, input.leverage);
  const entry = Math.max(0.01, input.entryPrice);

  const liquidationPrice =
    input.side === "long"
      ? entry * (1 - 1 / lev + mmr)
      : entry * (1 + 1 / lev - mmr);

  const roundedLiq = Number(liquidationPrice.toFixed(2));
  const comparison: ">=" | "<=" = input.side === "long" ? "<=" : ">=";
  const distanceToLiqPct =
    liveSpot && liveSpot > 0
      ? Number((((roundedLiq - liveSpot) / liveSpot) * 100).toFixed(2))
      : null;

  const recommendedHedgeUsd = Math.max(5, Math.round(input.collateralUsd * 0.12));
  const estimatedUnderwriterYieldPct = Number(
    ((recommendedHedgeUsd / Math.max(1, input.collateralUsd - recommendedHedgeUsd)) * 100).toFixed(1),
  );

  const plainEnglishSummary =
    input.side === "long"
      ? `If ${input.pair} finishes at or below $${roundedLiq} at expiry, YES pays $1.00 per token to offset your $${input.collateralUsd} margin at risk.`
      : `If ${input.pair} finishes at or above $${roundedLiq} at expiry, YES pays $1.00 per token to offset your $${input.collateralUsd} margin at risk.`;

  return {
    pair: input.pair,
    side: input.side,
    liquidationPrice: roundedLiq,
    marginAtRiskUsd: input.collateralUsd,
    distanceToLiqPct,
    comparison,
    recommendedHedgeUsd,
    estimatedUnderwriterYieldPct,
    plainEnglishSummary,
  };
}
