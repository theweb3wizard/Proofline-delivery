import type { Connection } from "@solana/web3.js";

export interface MarketSchedule {
  currentSlot: number;
  marketEndTs: number;
  targetSlot: number;
  maxSettlementSlot: number;
  durationSeconds: number;
}

const APPROX_SECONDS_PER_SLOT = 0.4;
const MAX_SETTLEMENT_WINDOW_SLOTS = 512;

/**
 * Build a slot/time schedule from confirmed Solana chain context. Slot-to-time
 * conversion remains an estimate; the on-chain signed slot is authoritative.
 */
export async function planMarketSchedule(
  connection: Connection,
  durationSeconds = 360,
): Promise<MarketSchedule> {
  if (!Number.isInteger(durationSeconds) || durationSeconds < 301) {
    throw new Error("PREDICT markets must run for more than five minutes.");
  }
  const currentSlot = await connection.getSlot("confirmed");
  const blockTime = await connection.getBlockTime(currentSlot);
  if (blockTime === null) throw new Error("Could not obtain confirmed chain block time. Try again.");

  const slotOffset = Math.ceil(durationSeconds / APPROX_SECONDS_PER_SLOT);
  const targetSlot = currentSlot + slotOffset;
  return {
    currentSlot,
    marketEndTs: blockTime + durationSeconds,
    targetSlot,
    maxSettlementSlot: targetSlot + MAX_SETTLEMENT_WINDOW_SLOTS,
    durationSeconds,
  };
}
