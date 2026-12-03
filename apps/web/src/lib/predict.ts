/**
 * Existing PREDICT market-engine client.
 *
 * Important: this must use the original PREDICT program ID. The creator must
 * NOT create Proofline markets through PmAmmClient.send.createMarket(), since
 * that would make the connected wallet the market authority. Use the
 * controller instruction builder for market creation, then use this client
 * for liquidity, swaps, reads and claims.
 */
import { Connection, PublicKey } from "@solana/web3.js";
import { PmAmmClient } from "@pm-amm/sdk";
import type { AnchorProvider } from "@anchor-lang/core";

export function createPredictClient(provider: AnchorProvider) {
  const programId = process.env.NEXT_PUBLIC_PREDICT_PROGRAM_ID;
  const collateralMint = process.env.NEXT_PUBLIC_PREDICT_COLLATERAL_MINT;
  if (!programId || !collateralMint) throw new Error("Missing PREDICT devnet program ID or collateral mint.");
  return PmAmmClient.fromProvider(provider, new PublicKey(programId), new PublicKey(collateralMint));
}

export function createReadOnlyPredictClient(connection: Connection) {
  const programId = process.env.NEXT_PUBLIC_PREDICT_PROGRAM_ID;
  const collateralMint = process.env.NEXT_PUBLIC_PREDICT_COLLATERAL_MINT;
  if (!programId || !collateralMint) throw new Error("Missing PREDICT devnet configuration.");
  return PmAmmClient.readOnly(connection, new PublicKey(programId), new PublicKey(collateralMint));
}
