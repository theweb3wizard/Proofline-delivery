#!/usr/bin/env node
/**
 * Autonomous Proofline Settlement Keeper
 *
 * Polls Proofline ResolutionRule accounts on Solana devnet, finds any market
 * that has passed its expiry + target_slot, and submits `settle_market`
 * against the live Pyth `PriceUpdateV2` account to earn the 0.01 SOL
 * permissionless settler bounty.
 *
 * Usage:
 *   PROOFLINE_PROGRAM_ID=<id> KEEPER_KEYPAIR_PATH=~/.config/solana/id.json node scripts/keeper.mjs
 */

import fs from "node:fs";
import { createRequire } from "node:module";

let require = createRequire(import.meta.url);
try {
  require.resolve("@solana/web3.js");
} catch {
  require = createRequire(new URL("../apps/web/package.json", import.meta.url));
}
const {
  Connection,
  Keypair,
  PublicKey,
  SYSVAR_CLOCK_PUBKEY,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} = require("@solana/web3.js");

const RPC_URL = process.env.SOLANA_RPC_URL || "https://api.devnet.solana.com";
const PROOFLINE_PROGRAM_ID = new PublicKey(
  process.env.PROOFLINE_PROGRAM_ID || process.env.NEXT_PUBLIC_PROOFLINE_PROGRAM_ID || "",
);
const PREDICT_PROGRAM_ID = new PublicKey(
  process.env.PREDICT_PROGRAM_ID || "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y",
);
const KEYPAIR_PATH =
  process.env.KEEPER_KEYPAIR_PATH || `${process.env.HOME || process.env.USERPROFILE}/.config/solana/id.json`;

const PYTH_FEED_ACCOUNTS = {
  "0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d": new PublicKey(
    "7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE",
  ),
  "0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43": new PublicKey(
    "4cSM2e6rvbGQUFiJbqytoVMi5GgghSMr8LwVrT9VPSPo",
  ),
  "0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace": new PublicKey(
    "4Ruku1Seg5iaUQT9pQmbfR9RB1r4iYWmiZhrh9A2idwo",
  ),
};

const RESOLUTION_RULE_LEN = 241;
const SETTLE_DISCRIMINATOR = Buffer.from([193, 153, 95, 216, 166, 6, 144, 217]);
const POLL_INTERVAL_MS = 10_000;

function decodeRule(address, data) {
  let offset = 8;
  const market = new PublicKey(data.subarray(offset, offset + 32));
  offset += 32;
  const creator = new PublicKey(data.subarray(offset, offset + 32));
  offset += 32;
  const marketId = data.readBigUInt64LE(offset);
  offset += 8;
  offset += 1; // pair
  const feedId = `0x${data.subarray(offset, offset + 32).toString("hex")}`;
  offset += 32;
  offset += 8 + 1; // threshold + comparison
  const marketEndTs = Number(data.readBigInt64LE(offset));
  offset += 8;
  const targetSlot = Number(data.readBigUInt64LE(offset));
  offset += 8;
  const maxSettlementSlot = Number(data.readBigUInt64LE(offset));
  offset += 8;
  const maxAgeSlots = data.readUInt16LE(offset);
  offset += 2;
  offset += 1 + 32; // minFeedSamples + ruleHash
  const settled = data.readUInt8(offset) === 1;
  return {
    address,
    market,
    creator,
    marketId,
    feedId,
    marketEndTs,
    targetSlot,
    maxSettlementSlot,
    maxAgeSlots,
    settled,
  };
}

function deriveMarketAuthority(marketId) {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(marketId);
  return PublicKey.findProgramAddressSync(
    [Buffer.from("market-authority"), bytes],
    PROOFLINE_PROGRAM_ID,
  )[0];
}

async function runOnce(connection, payer) {
  const accounts = await connection.getProgramAccounts(PROOFLINE_PROGRAM_ID, {
    commitment: "confirmed",
    filters: [{ dataSize: RESOLUTION_RULE_LEN }],
  });
  const currentSlot = await connection.getSlot("confirmed");
  const nowSec = Math.floor(Date.now() / 1000);

  const due = accounts
    .map((a) => decodeRule(a.pubkey, Buffer.from(a.account.data)))
    .filter(
      (r) =>
        !r.settled &&
        nowSec >= r.marketEndTs &&
        currentSlot >= r.targetSlot &&
        currentSlot <= r.maxSettlementSlot + r.maxAgeSlots,
    );

  if (due.length === 0) {
    console.log(`[${new Date().toISOString()}] slot=${currentSlot} | 0 markets due for settlement.`);
    return;
  }

  for (const rule of due) {
    try {
      const priceUpdate = PYTH_FEED_ACCOUNTS[rule.feedId];
      if (!priceUpdate) {
        console.warn(`  Skipping market #${rule.marketId}: unsupported feed ${rule.feedId}`);
        continue;
      }
      console.log(`Settling market #${rule.marketId} (${rule.market.toBase58()}) via Pyth ${priceUpdate.toBase58()}...`);
      const marketAuthority = deriveMarketAuthority(rule.marketId);
      const settleIx = new TransactionInstruction({
        programId: PROOFLINE_PROGRAM_ID,
        keys: [
          { pubkey: payer.publicKey, isSigner: true, isWritable: true },
          { pubkey: rule.market, isSigner: false, isWritable: true },
          { pubkey: rule.address, isSigner: false, isWritable: true },
          { pubkey: rule.creator, isSigner: false, isWritable: true },
          { pubkey: marketAuthority, isSigner: false, isWritable: true },
          { pubkey: PREDICT_PROGRAM_ID, isSigner: false, isWritable: false },
          { pubkey: priceUpdate, isSigner: false, isWritable: false },
          { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
          { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        ],
        data: SETTLE_DISCRIMINATOR,
      });

      const tx = new Transaction().add(settleIx);
      const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
      tx.recentBlockhash = blockhash;
      tx.feePayer = payer.publicKey;
      tx.sign(payer);
      const sig = await connection.sendRawTransaction(tx.serialize(), { preflightCommitment: "confirmed" });
      await connection.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
      console.log(`  Settled! TX: ${sig} (0.01 SOL bounty claimed)`);
    } catch (err) {
      console.error(`  Failed to settle #${rule.marketId}:`, err instanceof Error ? err.message : err);
    }
  }
}

async function main() {
  const secret = Uint8Array.from(JSON.parse(fs.readFileSync(KEYPAIR_PATH, "utf8")));
  const payer = Keypair.fromSecretKey(secret);
  const connection = new Connection(RPC_URL, "confirmed");
  console.log(`Proofline Keeper started | Wallet: ${payer.publicKey.toBase58()} | RPC: ${RPC_URL}`);
  while (true) {
    await runOnce(connection, payer).catch((e) => console.error("Keeper loop error:", e));
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
}

main();
