#!/usr/bin/env node
/**
 * Creates (stores) and simulates multi-source SOL/USD, BTC/USD, and ETH/USD
 * Switchboard On-Demand feeds on Crossbar v2, then prints the verified
 * 32-byte feed hashes to pin in onchain/programs/proofline/src/lib.rs and
 * apps/web/.env.local.
 */

const CROSSBAR_URL =
  process.env.NEXT_PUBLIC_SWITCHBOARD_CROSSBAR_URL || "https://crossbar.switchboard.xyz";

const FEEDS = [
  {
    pair: "SOL/USD",
    rustConst: "APPROVED_SOL_USD_FEED_ID",
    envVar: "NEXT_PUBLIC_SWITCHBOARD_FEED_ID",
    definition: {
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
    },
  },
  {
    pair: "BTC/USD",
    rustConst: "APPROVED_BTC_USD_FEED_ID",
    envVar: "NEXT_PUBLIC_SWITCHBOARD_BTC_FEED_ID",
    definition: {
      name: "Proofline BTC/USD Devnet",
      minOracleSamples: 3,
      minJobResponses: 2,
      maxJobRangePct: 5,
      jobs: [
        {
          tasks: [
            { httpTask: { url: "https://api.binance.com/api/v3/ticker/price?symbol=BTCUSDT" } },
            { jsonParseTask: { path: "$.price" } },
          ],
        },
        {
          tasks: [
            { httpTask: { url: "https://api.coinbase.com/v2/prices/BTC-USD/spot" } },
            { jsonParseTask: { path: "$.data.amount" } },
          ],
        },
        {
          tasks: [
            { httpTask: { url: "https://api.kraken.com/0/public/Ticker?pair=XBTUSD" } },
            { jsonParseTask: { path: "$.result.XXBTZUSD.c[0]" } },
          ],
        },
      ],
    },
  },
  {
    pair: "ETH/USD",
    rustConst: "APPROVED_ETH_USD_FEED_ID",
    envVar: "NEXT_PUBLIC_SWITCHBOARD_ETH_FEED_ID",
    definition: {
      name: "Proofline ETH/USD Devnet",
      minOracleSamples: 3,
      minJobResponses: 2,
      maxJobRangePct: 5,
      jobs: [
        {
          tasks: [
            { httpTask: { url: "https://api.binance.com/api/v3/ticker/price?symbol=ETHUSDT" } },
            { jsonParseTask: { path: "$.price" } },
          ],
        },
        {
          tasks: [
            { httpTask: { url: "https://api.coinbase.com/v2/prices/ETH-USD/spot" } },
            { jsonParseTask: { path: "$.data.amount" } },
          ],
        },
        {
          tasks: [
            { httpTask: { url: "https://api.kraken.com/0/public/Ticker?pair=ETHUSD" } },
            { jsonParseTask: { path: "$.result.XETHZUSD.c[0]" } },
          ],
        },
      ],
    },
  },
];

async function storeAndSimulate(entry) {
  const storeRes = await fetch(`${CROSSBAR_URL}/v2/store`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ feed: entry.definition }),
  });
  if (!storeRes.ok) {
    throw new Error(`${entry.pair} store failed (${storeRes.status}): ${await storeRes.text()}`);
  }
  const stored = await storeRes.json();
  const normalizedHex = stored.feedId.replace(/^0x/i, "").toLowerCase();

  const simRes = await fetch(`${CROSSBAR_URL}/v2/simulate/${normalizedHex}?network=devnet`);
  if (!simRes.ok) {
    throw new Error(`${entry.pair} simulate failed (${simRes.status}): ${await simRes.text()}`);
  }
  const sim = await simRes.json();
  return { ...entry, hex: normalizedHex, sim: sim.results ?? sim };
}

async function main() {
  const results = [];
  for (const f of FEEDS) {
    console.log(`Storing & simulating ${f.pair}...`);
    const r = await storeAndSimulate(f);
    console.log(`  Feed ID: 0x${r.hex}`);
    console.log(`  Simulated:`, JSON.stringify(r.sim));
    results.push(r);
  }

  console.log("\n=== Rust Constants (onchain/programs/proofline/src/lib.rs) ===");
  for (const r of results) {
    const bytes = r.hex.match(/.{2}/g).map((b) => `0x${b}`);
    console.log(`pub const ${r.rustConst}: [u8; 32] = [`);
    console.log(`    ${bytes.slice(0, 8).join(", ")},`);
    console.log(`    ${bytes.slice(8, 16).join(", ")},`);
    console.log(`    ${bytes.slice(16, 24).join(", ")},`);
    console.log(`    ${bytes.slice(24, 32).join(", ")},`);
    console.log(`];`);
  }

  console.log("\n=== Env Vars (apps/web/.env.local) ===");
  for (const r of results) {
    console.log(`${r.envVar}=0x${r.hex}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
