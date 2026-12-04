import type { AssetPair } from "@proofline/core";

export type SpotPrices = Partial<Record<AssetPair, number>>;

/**
 * Read-only spot price lookup for UI context (distance to threshold).
 * Never used for on-chain settlement; on-chain settlement uses Switchboard QuoteVerifier.
 */
export async function fetchLiveSpotPrices(): Promise<SpotPrices> {
  try {
    const res = await fetch(
      "https://api.coingecko.com/api/v3/simple/price?ids=solana,bitcoin,ethereum&vs_currencies=usd",
      { cache: "no-store" },
    );
    if (!res.ok) return {};
    const json = (await res.json()) as {
      solana?: { usd?: number };
      bitcoin?: { usd?: number };
      ethereum?: { usd?: number };
    };
    return {
      "SOL/USD": json.solana?.usd,
      "BTC/USD": json.bitcoin?.usd,
      "ETH/USD": json.ethereum?.usd,
    };
  } catch {
    return {};
  }
}
