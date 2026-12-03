#!/usr/bin/env node
/**
 * Creates (stores) and simulates a multi-source SOL/USD Switchboard On-Demand
 * feed on Crossbar v2, then prints the verified 32-byte feed hash to pin in:
 *   1. onchain/programs/proofline/src/lib.rs -> APPROVED_SOL_USD_FEED_ID
 *   2. apps/web/.env.local                  -> NEXT_PUBLIC_SWITCHBOARD_FEED_ID
 */

const CROSSBAR_URL = process.env.NEXT_PUBLIC_SWITCHBOARD_CROSSBAR_URL || "https://crossbar.switchboard.xyz";

const feedDefinition = {
  name: "Proofline SOL/USD Devnet",
  minOracleSamples: 3,
  minJobResponses: 2,
  maxJobRangePct: 5,
  jobs: [
    {
      tasks: [
        { httpTask: { url: "https://api.binance.com/api/v3/ticker/price?symbol=SOLUSDT" } },
        { jsonParseTask: { path: "$.price" } },
      ],
    },
    {
      tasks: [
        { httpTask: { url: "https://api.coinbase.com/v2/prices/SOL-USD/spot" } },
        { jsonParseTask: { path: "$.data.amount" } },
      ],
    },
    {
      tasks: [
        { httpTask: { url: "https://api.kraken.com/0/public/Ticker?pair=SOLUSD" } },
        { jsonParseTask: { path: "$.result.SOLUSD.c[0]" } },
      ],
    },
    {
      tasks: [
        { httpTask: { url: "https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd" } },
        { jsonParseTask: { path: "$.solana.usd" } },
      ],
    },
  ],
};

async function main() {
  console.log(`Storing SOL/USD feed definition on Crossbar (${CROSSBAR_URL})...`);
  const storeRes = await fetch(`${CROSSBAR_URL}/v2/store`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ feed: feedDefinition }),
  });

  if (!storeRes.ok) {
    throw new Error(`Crossbar store failed (${storeRes.status}): ${await storeRes.text()}`);
  }

  const stored = await storeRes.json();
  const feedId = stored.feedId;
  if (!feedId || !/^(0x)?[0-9a-fA-F]{64}$/.test(feedId)) {
    throw new Error(`Unexpected feedId from Crossbar: ${JSON.stringify(stored)}`);
  }

  const normalizedHex = feedId.replace(/^0x/i, "").toLowerCase();
  console.log(`Stored CID: ${stored.cid}`);
  console.log(`Verified Feed ID: 0x${normalizedHex}`);

  console.log("\nSimulating feed on devnet...");
  const simRes = await fetch(`${CROSSBAR_URL}/v2/simulate/${normalizedHex}?network=devnet`);
  if (!simRes.ok) {
    throw new Error(`Crossbar simulate failed (${simRes.status}): ${await simRes.text()}`);
  }
  const sim = await simRes.json();
  console.log("Simulation results:", JSON.stringify(sim.results ?? sim, null, 2));

  const bytes = normalizedHex.match(/.{2}/g).map((b) => `0x${b}`);
  console.log("\n--- Pin this in onchain/programs/proofline/src/lib.rs ---");
  console.log(`pub const APPROVED_SOL_USD_FEED_ID: [u8; 32] = [\n  ${bytes.slice(0, 8).join(", ")},\n  ${bytes.slice(8, 16).join(", ")},\n  ${bytes.slice(16, 24).join(", ")},\n  ${bytes.slice(24, 32).join(", ")},\n];`);
  console.log("\n--- Pin this in apps/web/.env.local ---");
  console.log(`NEXT_PUBLIC_SWITCHBOARD_FEED_ID=0x${normalizedHex}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
