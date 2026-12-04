"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AnchorProvider } from "@anchor-lang/core";
import type { SwapDirection } from "@pm-amm/sdk";
import { formatE8 } from "@proofline/core";
import { Connection, PublicKey, Transaction } from "@solana/web3.js";
import { createPredictClient } from "@/lib/predict";
import { minOutput, quoteSwap } from "@/lib/pm-amm-helpers";
import {
  fetchWalletBalances,
  simulateCreatorResolveFailure,
  type ProoflineMarketView,
  type WalletBalances,
} from "@/lib/markets";
import { buildSettlementInstructionBundle } from "@/lib/switchboard";
import { sendAndConfirmWalletTransaction, type ConnectedWallet } from "@/lib/wallet";

interface MarketDetailModalProps {
  view: ProoflineMarketView;
  connection: Connection;
  wallet: ConnectedWallet | null;
  currentSlot: number | null;
  onClose: () => void;
  onRefresh: () => Promise<void>;
  onNotice: (msg: string) => void;
}

export function MarketDetailModal({
  view,
  connection,
  wallet,
  currentSlot,
  onClose,
  onRefresh,
  onNotice,
}: MarketDetailModalProps) {
  const [tab, setTab] = useState<"trade" | "authority" | "settle">(
    view.rule.settled ? "settle" : "trade",
  );
  const [balances, setBalances] = useState<WalletBalances | null>(null);
  const [lpAmount, setLpAmount] = useState("25");
  const [swapDir, setSwapDir] = useState<SwapDirection>("usdcToYes");
  const [swapAmount, setSwapAmount] = useState("5");
  const [busy, setBusy] = useState(false);
  const [lastTxSig, setLastTxSig] = useState<string | null>(null);
  const [negTestResult, setNegTestResult] = useState<{
    rejected: boolean;
    errorSummary: string;
    logs: string[];
  } | null>(null);

  const loadBalances = useCallback(async () => {
    if (!wallet || !view.market) return;
    try {
      const b = await fetchWalletBalances(
        connection,
        wallet.publicKey,
        view.market.collateralMint,
        view.market.yesMint,
        view.market.noMint,
      );
      setBalances(b);
    } catch {
      // Ignore transient RPC balance fetch errors
    }
  }, [connection, wallet, view.market]);

  useEffect(() => {
    void loadBalances();
  }, [loadBalances]);

  const swapQuote = useMemo(() => {
    if (!view.market || !view.hasLiquidity) return null;
    const parsed = Number(swapAmount);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    try {
      const rawIn = Math.floor(parsed * 1_000_000);
      if (rawIn <= 0) return null;
      return quoteSwap(view.market, swapDir, rawIn);
    } catch {
      return null;
    }
  }, [view.market, view.hasLiquidity, swapDir, swapAmount]);

  function getPredictClient() {
    if (!wallet) throw new Error("Connect a wallet or 1-Tap Burner first.");
    const provider = new AnchorProvider(connection, wallet as never, {
      commitment: "confirmed",
    });
    return createPredictClient(provider);
  }

  async function handleDepositLiquidity() {
    if (!view.market) return;
    const amount = Number(lpAmount);
    if (!Number.isFinite(amount) || amount <= 0) {
      onNotice("Enter a positive mUSDC liquidity amount.");
      return;
    }
    setBusy(true);
    try {
      const client = getPredictClient();
      const sig = await client.send.depositLiquidity(view.rule.market, amount);
      setLastTxSig(sig);
      onNotice(`Deposited ${amount} mUSDC liquidity (${sig.slice(0, 8)}…).`);
      await Promise.all([onRefresh(), loadBalances()]);
    } catch (err) {
      onNotice(err instanceof Error ? err.message : "Liquidity deposit failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSwap() {
    if (!view.market || !swapQuote) return;
    const rawIn = Math.floor(Number(swapAmount) * 1_000_000);
    const minOut = minOutput(swapQuote, 150); // 1.5% slippage tolerance
    setBusy(true);
    try {
      const client = getPredictClient();
      const sig = await client.send.swap(view.rule.market, swapDir, rawIn, minOut);
      setLastTxSig(sig);
      onNotice(`Swap confirmed (${sig.slice(0, 8)}…).`);
      await Promise.all([onRefresh(), loadBalances()]);
    } catch (err) {
      onNotice(err instanceof Error ? err.message : "Swap failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleClaimWinnings() {
    if (!view.market) return;
    setBusy(true);
    try {
      const client = getPredictClient();
      const sig = await client.send.claimWinnings(view.rule.market);
      setLastTxSig(sig);
      onNotice(`Claimed winning payout (${sig.slice(0, 8)}…).`);
      await Promise.all([onRefresh(), loadBalances()]);
    } catch (err) {
      onNotice(err instanceof Error ? err.message : "Claim failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSimulateCreatorResolve() {
    const predictIdRaw = process.env.NEXT_PUBLIC_PREDICT_PROGRAM_ID;
    if (!predictIdRaw) return;
    setBusy(true);
    try {
      const res = await simulateCreatorResolveFailure(
        connection,
        new PublicKey(predictIdRaw),
        view.rule.creator,
        view.rule.market,
      );
      setNegTestResult(res);
      onNotice(
        res.rejected
          ? "Verified: PREDICT rejected creator manual resolution (Unauthorized)."
          : "Warning: simulation did not reject!",
      );
    } catch (err) {
      onNotice(err instanceof Error ? err.message : "Simulation failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handlePermissionlessSettle() {
    if (!wallet) {
      onNotice("Connect a wallet (e.g. Burner B) to submit permissionless settlement.");
      return;
    }
    setBusy(true);
    try {
      const bundle = await buildSettlementInstructionBundle({
        connection,
        wallet,
        creator: view.rule.creator,
        marketId: view.rule.marketId,
        feedId: view.rule.feedId,
      });
      const tx = new Transaction().add(...bundle.instructions);
      const sig = await sendAndConfirmWalletTransaction(connection, wallet, tx);
      setLastTxSig(sig);
      onNotice(`Market settled on-chain! Receipt recorded (${sig.slice(0, 8)}…).`);
      await Promise.all([onRefresh(), loadBalances()]);
    } catch (err) {
      onNotice(err instanceof Error ? err.message : "Settlement failed.");
    } finally {
      setBusy(false);
    }
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expired = nowSec >= Number(view.rule.marketEndTs);
  const targetReached = currentSlot !== null && BigInt(currentSlot) >= view.rule.targetSlot;
  const inWindow =
    currentSlot !== null &&
    BigInt(currentSlot) <= view.rule.maxSettlementSlot + BigInt(view.rule.maxAgeSlots);
  const yesPct = view.state ? Math.round(view.state.price * 100) : 50;
  const noPct = 100 - yesPct;

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true">
      <div className="modal-card">
        <div className="modal-header">
          <div>
            <span className="panel-kicker">
              MARKET #{view.rule.marketId.toString()} ·{" "}
              {view.authorityVerified ? "AUTHORITY PDA VERIFIED ✓" : "CHECKING AUTHORITY"}
            </span>
            <h3>{view.question}</h3>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <button
              className="mini-btn"
              onClick={() => {
                const url = `${window.location.origin}/api/actions/market/${view.rule.marketId.toString()}`;
                void navigator.clipboard?.writeText(url);
                onNotice(`Copied Solana Blink Action URL: ${url}`);
              }}
            >
              Copy Blink URL
            </button>
            <button className="close-button" onClick={onClose} aria-label="Close modal">
              ✕
            </button>
          </div>
        </div>

        <div className="modal-tabs">
          <button
            className={tab === "trade" ? "modal-tab active" : "modal-tab"}
            onClick={() => setTab("trade")}
          >
            Trade & Liquidity
          </button>
          <button
            className={tab === "authority" ? "modal-tab active" : "modal-tab"}
            onClick={() => setTab("authority")}
          >
            Rule & Authority Proof
          </button>
          <button
            className={tab === "settle" ? "modal-tab active" : "modal-tab"}
            onClick={() => setTab("settle")}
          >
            {view.rule.settled ? "On-Chain Receipt ✓" : "Settle (Permissionless)"}
          </button>
        </div>

        {lastTxSig && (
          <div className="tx-banner">
            <span>Last TX:</span>
            <a
              href={`https://solscan.io/tx/${lastTxSig}?cluster=devnet`}
              target="_blank"
              rel="noreferrer"
            >
              {lastTxSig.slice(0, 14)}…{lastTxSig.slice(-8)} ↗
            </a>
          </div>
        )}

        {tab === "trade" && (
          <div className="modal-body">
            <div className="prob-bar-wrap">
              <div className="prob-labels">
                <span className="yes-label">YES {yesPct}%</span>
                <span className="no-label">NO {noPct}%</span>
              </div>
              <div className="prob-bar">
                <div className="prob-fill-yes" style={{ width: `${yesPct}%` }} />
              </div>
            </div>

            {balances && (
              <div className="balance-strip">
                <span>WALLET BALANCES:</span>
                <b>{balances.sol.toFixed(3)} SOL</b>
                <b>{balances.musdc.toFixed(2)} mUSDC</b>
                <b>{balances.yes.toFixed(2)} YES</b>
                <b>{balances.no.toFixed(2)} NO</b>
              </div>
            )}

            {view.rule.settled ? (
              <div className="settled-callout">
                <strong>
                  Market settled: {view.rule.winningSide === 1 ? "YES" : "NO"} wins
                </strong>
                <span>
                  Winning token holders can redeem 1 mUSDC per winning token directly through
                  PREDICT.
                </span>
                <button
                  className="primary-button"
                  disabled={busy || !wallet}
                  onClick={handleClaimWinnings}
                >
                  {busy ? "Claiming…" : "Claim Winnings through PREDICT →"}
                </button>
              </div>
            ) : (
              <div className="trade-grid">
                <div className="trade-box">
                  <span className="field-label">SWAP OUTCOME TOKENS (PREDICT pm-AMM)</span>
                  <select
                    className="select-field full-field"
                    value={swapDir}
                    onChange={(e) => setSwapDir(e.target.value as SwapDirection)}
                  >
                    <option value="usdcToYes">Buy YES — Protection (mUSDC → YES)</option>
                    <option value="usdcToNo">Buy NO — Underwrite (mUSDC → NO)</option>
                    <option value="yesToUsdc">Sell YES (YES → mUSDC)</option>
                    <option value="noToUsdc">Sell NO (NO → mUSDC)</option>
                    <option value="yesToNo">Flip YES → NO</option>
                    <option value="noToYes">Flip NO → YES</option>
                  </select>
                  <label className="field-label">AMOUNT IN</label>
                  <div className="threshold-field">
                    <input
                      type="number"
                      min="0.1"
                      step="0.5"
                      value={swapAmount}
                      onChange={(e) => setSwapAmount(e.target.value)}
                    />
                  </div>
                  <div className="quote-summary">
                    {!view.hasLiquidity ? (
                      <span>Pool needs initial liquidity before swaps can execute.</span>
                    ) : swapQuote ? (
                      <>
                        <span>
                          Est. output: <b>{(swapQuote.out / 1_000_000).toFixed(4)}</b>
                        </span>
                        <span>
                          Fee (2%): <b>{(swapQuote.fee / 1_000_000).toFixed(4)}</b>
                        </span>
                      </>
                    ) : (
                      <span>Market expired or invalid amount.</span>
                    )}
                  </div>
                  <button
                    className="primary-button"
                    disabled={busy || !wallet || !swapQuote}
                    onClick={handleSwap}
                  >
                    {busy ? "Submitting…" : "Execute Swap →"}
                  </button>
                </div>

                <div className="trade-box">
                  <span className="field-label">PROVIDE LIQUIDITY (PREDICT pm-AMM)</span>
                  <p className="mini-help">
                    Deposit mUSDC into PREDICT&apos;s Paradigm pm-AMM. Dynamic liquidity decays as{" "}
                    <code>L_eff = L_0·√(T−t)</code> so LPs are protected from toxic arbitrage near
                    expiry.
                  </p>
                  <label className="field-label">DEPOSIT AMOUNT (mUSDC)</label>
                  <div className="threshold-field">
                    <input
                      type="number"
                      min="1"
                      step="5"
                      value={lpAmount}
                      onChange={(e) => setLpAmount(e.target.value)}
                    />
                  </div>
                  <button
                    className="secondary-button"
                    disabled={busy || !wallet}
                    onClick={handleDepositLiquidity}
                  >
                    {busy ? "Depositing…" : "Deposit mUSDC Liquidity"}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {tab === "authority" && (
          <div className="modal-body">
            <div className="spec-table">
              <div>
                <span>PREDICT MARKET</span>
                <code>{view.rule.market.toBase58()}</code>
              </div>
              <div>
                <span>CREATOR WALLET</span>
                <code>{view.rule.creator.toBase58()}</code>
              </div>
              <div>
                <span>MARKET AUTHORITY PDA</span>
                <code>{view.marketAuthorityPda.toBase58()}</code>
              </div>
              <div>
                <span>AUTHORITY CHECK</span>
                <b className={view.authorityVerified ? "ok-text" : "warn-text"}>
                  {view.authorityVerified
                    ? "market.authority == Proofline PDA (creator is NOT authority)"
                    : "Mismatch"}
                </b>
              </div>
              <div>
                <span>RULE PDA</span>
                <code>{view.rule.address.toBase58()}</code>
              </div>
              <div>
                <span>RULE HASH</span>
                <code>{view.rule.ruleHash}</code>
              </div>
              <div>
                <span>SWITCHBOARD FEED ID</span>
                <code>{view.rule.feedId}</code>
              </div>
              <div>
                <span>CONDITION & THRESHOLD</span>
                <b>
                  {view.rule.comparison === "gte" ? ">=" : "<="} ${view.thresholdFormatted}
                </b>
              </div>
              <div>
                <span>TARGET / MAX SLOT</span>
                <b>
                  {view.rule.targetSlot.toString()} → {view.rule.maxSettlementSlot.toString()} (max
                  age {view.rule.maxAgeSlots} slots)
                </b>
              </div>
            </div>

            <div className="neg-test-box">
              <div>
                <strong>Prove Creator Cannot Manually Resolve</strong>
                <p>
                  Simulate calling PREDICT&apos;s <code>resolve_market</code> directly from the
                  creator wallet. Because <code>market.authority</code> is the Proofline PDA,
                  PREDICT must reject it.
                </p>
              </div>
              <button
                className="secondary-button"
                disabled={busy}
                onClick={handleSimulateCreatorResolve}
              >
                {busy ? "Simulating…" : "Run Creator-Resolve Negative Test"}
              </button>
              {negTestResult && (
                <div className="sim-result">
                  <b>
                    {negTestResult.rejected
                      ? "✓ REJECTED BY PREDICT PROGRAM"
                      : "✗ Unexpectedly accepted"}
                  </b>
                  <code>{negTestResult.errorSummary}</code>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "settle" && (
          <div className="modal-body">
            {view.rule.settled ? (
              <div className="receipt-panel">
                <div className="receipt-head">
                  <span className="status status-settled">ON-CHAIN PROOF RECEIPT</span>
                  <strong>Outcome: {view.rule.winningSide === 1 ? "YES" : "NO"}</strong>
                </div>
                <div className="spec-table">
                  <div>
                    <span>OBSERVED SOL/USD</span>
                    <b>${formatE8(view.rule.settledValueE8.toString())}</b>
                  </div>
                  <div>
                    <span>COMMITTED THRESHOLD</span>
                    <b>
                      {view.rule.comparison === "gte" ? ">=" : "<="} ${view.thresholdFormatted}
                    </b>
                  </div>
                  <div>
                    <span>ORACLE SIGNED SLOT</span>
                    <b>{view.rule.settledSlot.toString()}</b>
                  </div>
                  <div>
                    <span>SETTLED AT (UTC)</span>
                    <b>{new Date(Number(view.rule.settledAt) * 1000).toUTCString()}</b>
                  </div>
                  <div>
                    <span>SETTLER WALLET</span>
                    <code>{view.rule.settledBy.toBase58()}</code>
                  </div>
                  <div>
                    <span>FEED ID</span>
                    <code>{view.rule.feedId}</code>
                  </div>
                  <div>
                    <span>RULE HASH</span>
                    <code>{view.rule.ruleHash}</code>
                  </div>
                </div>
                <div className="receipt-links">
                  <a
                    href={`https://solscan.io/account/${view.rule.address.toBase58()}?cluster=devnet`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Inspect Rule PDA on Solscan ↗
                  </a>
                  <a
                    href={`https://solscan.io/account/${view.rule.market.toBase58()}?cluster=devnet`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Inspect PREDICT Market ↗
                  </a>
                </div>
              </div>
            ) : (
              <div className="settle-panel">
                <div className="timeline-checks">
                  <div className={expired ? "check-ok" : "check-pending"}>
                    <span>{expired ? "✓" : "○"}</span>
                    <div>
                      <b>1. Market Expiry</b>
                      <span>
                        Ends {new Date(Number(view.rule.marketEndTs) * 1000).toLocaleTimeString()} (
                        {expired ? "Expired" : "Trading open"})
                      </span>
                    </div>
                  </div>
                  <div className={targetReached ? "check-ok" : "check-pending"}>
                    <span>{targetReached ? "✓" : "○"}</span>
                    <div>
                      <b>2. Target Slot Reached</b>
                      <span>
                        Target {view.rule.targetSlot.toString()} · Current{" "}
                        {currentSlot?.toLocaleString() ?? "…"}
                      </span>
                    </div>
                  </div>
                  <div className={inWindow ? "check-ok" : "check-pending"}>
                    <span>{inWindow ? "✓" : "○"}</span>
                    <div>
                      <b>3. Settlement Window</b>
                      <span>
                        Max signed slot {view.rule.maxSettlementSlot.toString()} (+
                        {view.rule.maxAgeSlots} age)
                      </span>
                    </div>
                  </div>
                </div>

                <p className="mini-help">
                  Any wallet (including Burner B or an autonomous Keeper) can submit
                  Switchboard&apos;s managed oracle update + Proofline&apos;s{" "}
                  <code>settle_market</code> in one atomic tx to earn the{" "}
                  <b>0.01 SOL settler bounty</b>.
                </p>

                <button
                  className="primary-button"
                  disabled={busy || !wallet || !expired || !targetReached}
                  onClick={handlePermissionlessSettle}
                >
                  {busy
                    ? "Fetching Switchboard quote & settling…"
                    : "Fetch Switchboard Quote & Settle Market →"}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
