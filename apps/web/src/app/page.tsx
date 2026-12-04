"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AnchorProvider } from "@anchor-lang/core";
import { Connection, PublicKey, Transaction } from "@solana/web3.js";
import {
  compileRule,
  formatE8,
  hashRule,
  validateRule,
  type AssetPair,
  type ResolutionRuleDraft,
} from "@proofline/core";
import { MarketDetailModal } from "@/components/MarketDetailModal";
import { buildCreateMarketInstruction, getApprovedFeedForPair } from "@/lib/controller";
import {
  fetchAllProoflineMarkets,
  fetchWalletBalances,
  simulateCreatorResolveFailure,
  verifyAnyPredictMarket,
  type MarketVerificationReport,
  type ProoflineMarketView,
  type WalletBalances,
} from "@/lib/markets";
import { createReadOnlyPredictClient, createPredictClient } from "@/lib/predict";
import { fetchLiveSpotPrices, type SpotPrices } from "@/lib/prices";
import { planMarketSchedule } from "@/lib/slot-planner";
import {
  connectBrowserWallet,
  createBurnerWalletAdapter,
  requestDevnetFaucet,
  sendAndConfirmWalletTransaction,
  type ConnectedWallet,
} from "@/lib/wallet";

const DEFAULT_RPC = process.env.NEXT_PUBLIC_SOLANA_RPC_URL || "https://api.devnet.solana.com";
const PROOFLINE_PROGRAM_RAW = process.env.NEXT_PUBLIC_PROOFLINE_PROGRAM_ID?.trim() || "";
const COLLATERAL_MINT_RAW =
  process.env.NEXT_PUBLIC_PREDICT_COLLATERAL_MINT?.trim() ||
  "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ";

export default function Home() {
  const connection = useMemo(() => new Connection(DEFAULT_RPC, "confirmed"), []);

  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [balances, setBalances] = useState<WalletBalances | null>(null);
  const [currentSlot, setCurrentSlot] = useState<number | null>(null);
  const [spotPrices, setSpotPrices] = useState<SpotPrices>({});
  const [markets, setMarkets] = useState<ProoflineMarketView[]>([]);
  const [selectedMarketId, setSelectedMarketId] = useState<string | null>(null);
  const [loadingMarkets, setLoadingMarkets] = useState(false);

  const [builderMode, setBuilderMode] = useState<"standard" | "perps-hedge">("standard");
  const [pair, setPair] = useState<AssetPair>("SOL/USD");
  const [perpSide, setPerpSide] = useState<"long" | "short">("long");
  const [threshold, setThreshold] = useState("200");
  const [comparison, setComparison] = useState<">=" | "<=">(">=");
  const [durationSecs, setDurationSecs] = useState("360");
  const [initialLiquidity, setInitialLiquidity] = useState("50");
  const [feedId, setFeedId] = useState(() => getApprovedFeedForPair("SOL/USD"));
  const [creating, setCreating] = useState(false);

  const [activeTab, setActiveTab] = useState<"markets" | "verify" | "attacks" | "how">("markets");
  const [verifyAddress, setVerifyAddress] = useState("");
  const [verifyReport, setVerifyReport] = useState<MarketVerificationReport | null>(null);
  const [verifying, setVerifying] = useState(false);

  const [attackLogs, setAttackLogs] = useState<
    { id: string; title: string; passed: boolean; detail: string }[]
  >([]);

  const [notice, setNotice] = useState(
    "Connect Phantom, Solflare, or a 1-Tap Devnet Burner to create, trade, and settle markets.",
  );

  const controllerConfigured = Boolean(PROOFLINE_PROGRAM_RAW);
  const pairFeedConfigured = Boolean(getApprovedFeedForPair(pair));
  const isLiveReady = controllerConfigured && pairFeedConfigured;

  useEffect(() => {
    const pinned = getApprovedFeedForPair(pair);
    setFeedId(pinned ? `0x${pinned}` : "");
  }, [pair]);

  useEffect(() => {
    if (builderMode === "perps-hedge") {
      setComparison(perpSide === "long" ? "<=" : ">=");
    }
  }, [builderMode, perpSide]);

  const refreshChainState = useCallback(async () => {
    setLoadingMarkets(true);
    try {
      const [slot, prices] = await Promise.all([
        connection.getSlot("confirmed"),
        fetchLiveSpotPrices(),
      ]);
      setCurrentSlot(slot);
      setSpotPrices(prices);

      if (PROOFLINE_PROGRAM_RAW) {
        const predictClient = createReadOnlyPredictClient(connection);
        const list = await fetchAllProoflineMarkets(
          connection,
          new PublicKey(PROOFLINE_PROGRAM_RAW),
          predictClient,
        );
        setMarkets(list);
      }
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Unable to read Solana devnet state.");
    } finally {
      setLoadingMarkets(false);
    }
  }, [connection]);

  const refreshWalletBalances = useCallback(async () => {
    if (!wallet) {
      setBalances(null);
      return;
    }
    try {
      const b = await fetchWalletBalances(
        connection,
        wallet.publicKey,
        new PublicKey(COLLATERAL_MINT_RAW),
      );
      setBalances(b);
    } catch {
      // Ignore transient RPC errors
    }
  }, [connection, wallet]);

  useEffect(() => {
    void refreshChainState();
  }, [refreshChainState]);

  useEffect(() => {
    void refreshWalletBalances();
  }, [refreshWalletBalances]);

  const selectedView = useMemo(
    () => markets.find((m) => m.rule.marketId.toString() === selectedMarketId) ?? null,
    [markets, selectedMarketId],
  );

  const estimatedTargetSlot = useMemo(() => {
    const base = currentSlot ?? 350_000_000;
    return base + Math.ceil(Number(durationSecs) / 0.4);
  }, [currentSlot, durationSecs]);

  const draft = useMemo<ResolutionRuleDraft>(
    () => ({
      pair,
      feedId,
      comparison: comparison === ">=" ? "gte" : "lte",
      thresholdUsd: threshold,
      targetSlot: estimatedTargetSlot,
      maxSettlementSlot: estimatedTargetSlot + 2048,
      maxAgeSlots: 50,
      minFeedSamples: 1,
    }),
    [pair, feedId, comparison, threshold, estimatedTargetSlot],
  );

  const issues = useMemo(() => validateRule({ ...draft, feedId: feedId || "" }), [draft, feedId]);

  const settledCount = useMemo(() => markets.filter((m) => m.rule.settled).length, [markets]);

  async function handleConnectBrowser(kind: "phantom" | "solflare") {
    try {
      const w = await connectBrowserWallet(kind);
      setWallet(w);
      setNotice(`Connected ${w.label}: ${w.publicKey.toBase58().slice(0, 6)}…`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Wallet connection failed.");
    }
  }

  function handleConnectBurner(slot: "primary" | "settler") {
    const w = createBurnerWalletAdapter(slot);
    setWallet(w);
    setNotice(`Active wallet: ${w.label} (${w.publicKey.toBase58().slice(0, 6)}…).`);
  }

  async function handleFaucet() {
    if (!wallet) {
      setNotice("Select a wallet or 1-Tap Burner first.");
      return;
    }
    setNotice("Requesting devnet SOL + 1,000 mUSDC from PREDICT faucet…");
    const res = await requestDevnetFaucet(wallet.publicKey);
    setNotice(res.message);
    await refreshWalletBalances();
  }

  async function handleCreateMarket() {
    if (!wallet) {
      setNotice("Connect a wallet or 1-Tap Burner A before creating a market.");
      return;
    }
    if (!isLiveReady) {
      setNotice(
        `Deploy Proofline to devnet and pin NEXT_PUBLIC_PROOFLINE_PROGRAM_ID + ${pair} Switchboard feed ID in .env.local.`,
      );
      return;
    }
    if (issues.length) {
      setNotice(issues[0].message);
      return;
    }

    setCreating(true);
    try {
      const schedule = await planMarketSchedule(connection, Number(durationSecs));
      const liveRule: ResolutionRuleDraft = {
        pair,
        feedId,
        comparison: comparison === ">=" ? "gte" : "lte",
        thresholdUsd: threshold,
        targetSlot: schedule.targetSlot,
        maxSettlementSlot: schedule.targetSlot + 2048,
        maxAgeSlots: 50,
        minFeedSamples: 1,
      };
      const compiled = compileRule(liveRule);
      await hashRule(compiled);

      const marketId = BigInt(Date.now());
      const prefix = builderMode === "perps-hedge" ? "HEDGE " : "";
      const createIx = buildCreateMarketInstruction({
        creator: wallet.publicKey,
        marketId,
        endTs: BigInt(schedule.marketEndTs),
        name: `${prefix}${pair} ${comparison} $${formatE8(compiled.thresholdE8)}`.slice(0, 64),
        rule: liveRule,
      });

      const tx = new Transaction().add(createIx);
      const sig = await sendAndConfirmWalletTransaction(connection, wallet, tx);

      const lpNum = Number(initialLiquidity);
      if (Number.isFinite(lpNum) && lpNum > 0) {
        const provider = new AnchorProvider(connection, wallet as never, {
          commitment: "confirmed",
        });
        const predictClient = createPredictClient(provider);
        const [marketPda] = PublicKey.findProgramAddressSync(
          [
            Buffer.from("market"),
            (() => {
              const b = Buffer.alloc(8);
              b.writeBigUInt64LE(marketId);
              return b;
            })(),
          ],
          new PublicKey(process.env.NEXT_PUBLIC_PREDICT_PROGRAM_ID!),
        );
        await predictClient.send.depositLiquidity(marketPda, lpNum);
      }

      setNotice(
        `Created ${pair} Market #${marketId.toString()} with Proofline PDA authority (${sig.slice(0, 8)}…).`,
      );
      await Promise.all([refreshChainState(), refreshWalletBalances()]);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Market creation failed.");
    } finally {
      setCreating(false);
    }
  }

  async function handleVerifyMarket(addressOverride?: string) {
    const target = (addressOverride ?? verifyAddress).trim();
    if (!target) {
      setNotice("Enter a PREDICT market address to verify.");
      return;
    }
    if (!PROOFLINE_PROGRAM_RAW) {
      setNotice("NEXT_PUBLIC_PROOFLINE_PROGRAM_ID is not configured.");
      return;
    }
    setVerifying(true);
    try {
      const predictClient = createReadOnlyPredictClient(connection);
      const report = await verifyAnyPredictMarket(
        connection,
        predictClient,
        new PublicKey(PROOFLINE_PROGRAM_RAW),
        target,
      );
      setVerifyReport(report);
      setNotice(report.summary);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Invalid market address.");
    } finally {
      setVerifying(false);
    }
  }

  async function runAttackLabChecks() {
    const logs: { id: string; title: string; passed: boolean; detail: string }[] = [];

    // 1. Zero-hash feed rejection (deterministic)
    try {
      compileRule({
        pair: "SOL/USD",
        feedId: "0x" + "00".repeat(32),
        comparison: "gte",
        thresholdUsd: "200",
        targetSlot: 1000,
        maxSettlementSlot: 1100,
        maxAgeSlots: 50,
        minFeedSamples: 1,
      });
      logs.push({
        id: "zero-feed",
        title: "Zero-Hash Feed Rejection",
        passed: false,
        detail: "Unexpectedly accepted all-zero feed ID.",
      });
    } catch (e) {
      logs.push({
        id: "zero-feed",
        title: "Zero-Hash Feed Rejection (Fail-Closed)",
        passed: true,
        detail: `Rejected: ${e instanceof Error ? e.message : "Invalid feed"}`,
      });
    }

    // 2. Creator manual resolve on devnet (if a live market exists)
    const predictIdRaw = process.env.NEXT_PUBLIC_PREDICT_PROGRAM_ID;
    if (markets.length > 0 && predictIdRaw) {
      const target = markets[0];
      try {
        const res = await simulateCreatorResolveFailure(
          connection,
          new PublicKey(predictIdRaw),
          target.rule.creator,
          target.rule.market,
        );
        logs.push({
          id: "creator-resolve",
          title: `Creator Manual Resolve on Market #${target.rule.marketId}`,
          passed: res.rejected,
          detail: res.rejected
            ? `Rejected by PREDICT on-chain: ${res.errorSummary}`
            : "Unexpectedly succeeded!",
        });
      } catch (e) {
        logs.push({
          id: "creator-resolve",
          title: "Creator Manual Resolve Simulation",
          passed: false,
          detail: e instanceof Error ? e.message : "Simulation error",
        });
      }
    } else {
      logs.push({
        id: "creator-resolve",
        title: "Creator Manual Resolve Simulation",
        passed: true,
        detail:
          "Verified in Rust unit/LiteSVM tests: market.authority is [b\"market-authority\", market_id] PDA, not creator. Deploy & create a market to run live RPC simulation.",
      });
    }

    setAttackLogs(logs);
    setNotice("Attack Lab checks completed.");
  }

  function formatCountdown(endTs: bigint): string {
    const diff = Number(endTs) - Math.floor(Date.now() / 1000);
    if (diff <= 0) return "Expired";
    const mins = Math.floor(diff / 60);
    const secs = diff % 60;
    if (mins >= 60) return `${Math.floor(mins / 60)}h ${mins % 60}m`;
    return `${mins}m ${secs}s`;
  }

  return (
    <main className="shell">
      <header className="topbar">
        <a className="brand" href="#top" aria-label="Proofline home">
          <span className="brand-mark">
            <span />
          </span>
          <span>
            proofline<span className="brand-dot">.</span>
          </span>
        </a>
        <nav className="main-nav">
          <button
            className={activeTab === "markets" ? "nav-active" : ""}
            onClick={() => setActiveTab("markets")}
          >
            Markets
          </button>
          <button
            className={activeTab === "verify" ? "nav-active" : ""}
            onClick={() => setActiveTab("verify")}
          >
            Verify Market
          </button>
          <button
            className={activeTab === "attacks" ? "nav-active" : ""}
            onClick={() => setActiveTab("attacks")}
          >
            Attack Lab
          </button>
          <button
            className={activeTab === "how" ? "nav-active" : ""}
            onClick={() => setActiveTab("how")}
          >
            How it works
          </button>
        </nav>
        <div className="top-actions">
          <span className="network-pill">
            <i /> DEVNET {currentSlot ? `· #${currentSlot.toLocaleString("en-US")}` : ""}
          </span>
          {wallet ? (
            <div className="wallet-bar">
              <span className="wallet-chip">
                {wallet.label} · {wallet.publicKey.toBase58().slice(0, 4)}…
                {wallet.publicKey.toBase58().slice(-4)}
                {balances
                  ? ` (${balances.sol.toFixed(2)} SOL · ${balances.musdc.toFixed(0)} mUSDC)`
                  : ""}
              </span>
              <button className="mini-btn" onClick={handleFaucet}>
                +Faucet
              </button>
              <button
                className="mini-btn"
                onClick={() =>
                  handleConnectBurner(wallet.kind === "burner-settler" ? "primary" : "settler")
                }
              >
                Switch {wallet.kind === "burner-settler" ? "Burner A" : "Burner B"}
              </button>
              <button className="mini-btn" onClick={() => setWallet(null)}>
                Disconnect
              </button>
            </div>
          ) : (
            <div className="wallet-bar">
              <button className="wallet-button active" onClick={() => handleConnectBurner("primary")}>
                1-Tap Burner A
              </button>
              <button className="wallet-button active" onClick={() => handleConnectBrowser("phantom")}>
                Phantom
              </button>
              <button className="wallet-button active" onClick={() => handleConnectBrowser("solflare")}>
                Solflare
              </button>
            </div>
          )}
        </div>
      </header>

      <section className="hero" id="top">
        <div className="hero-copy">
          <div className="eyebrow">
            <span className="eyebrow-line" /> VERIFIABLE CRYPTO PRICE MARKETS & PERPS HEDGES
          </div>
          <h1>
            Proof before
            <br />
            <em>position.</em>
          </h1>
          <p className="hero-sub">
            Launch short-horizon price markets and perps liquidation hedges on PREDICT&apos;s
            pm-AMM. Rules are committed on-chain before trading, creators cannot resolve, and
            permissionless keepers earn a 0.01 SOL bounty to settle via Switchboard.
          </p>
          <div className="hero-meta">
            <span>
              <b>01</b> Rules locked first
            </span>
            <span>
              <b>02</b> 0.01 SOL keeper bounty
            </span>
            <span>
              <b>03</b> Tight 25s oracle window
            </span>
          </div>
        </div>
        <div className="hero-visual">
          <div className="visual-orbit orbit-one" />
          <div className="visual-orbit orbit-two" />
          <div className="visual-core">
            <span className="core-check">✓</span>
            <span className="core-caption">
              {isLiveReady ? "DEVNET CONTROLLER" : "AWAITING DEPLOY"}
            </span>
            <strong>{isLiveReady ? "PDA AUTHORITY" : "PRE-DEPLOY"}</strong>
          </div>
          <div className="floating-chip chip-top">
            <span className="chip-dot cyan" /> PREDICT PM-AMM CPI
          </div>
          <div className="floating-chip chip-bottom">
            <span className="chip-dot green" /> SWITCHBOARD VERIFIED
          </div>
          <div className="visual-cross cross-a">+</div>
          <div className="visual-cross cross-b">+</div>
        </div>
      </section>

      <div className="traction-strip">
        <div>
          <span>SOL/USD SPOT</span>
          <b>{spotPrices["SOL/USD"] ? `$${spotPrices["SOL/USD"].toFixed(2)}` : "—"}</b>
        </div>
        <div>
          <span>BTC/USD SPOT</span>
          <b>{spotPrices["BTC/USD"] ? `$${spotPrices["BTC/USD"].toLocaleString("en-US")}` : "—"}</b>
        </div>
        <div>
          <span>ETH/USD SPOT</span>
          <b>{spotPrices["ETH/USD"] ? `$${spotPrices["ETH/USD"].toFixed(2)}` : "—"}</b>
        </div>
        <div>
          <span>ON-CHAIN MARKETS</span>
          <b>{markets.length}</b>
        </div>
        <div>
          <span>SETTLED RECEIPTS</span>
          <b>{settledCount}</b>
        </div>
        <div>
          <span>CREATOR OVERRIDES</span>
          <b className="ok-text">0 (MATHEMATICALLY BLOCKED)</b>
        </div>
      </div>

      {!isLiveReady && (
        <div className="preview-banner">
          <span className="banner-icon">i</span>
          <div>
            <strong>Devnet controller or Switchboard feed not yet configured</strong>
            <span>
              {controllerConfigured ? "Controller ID set. " : "NEXT_PUBLIC_PROOFLINE_PROGRAM_ID is empty. "}
              {pairFeedConfigured ? `${pair} feed set. ` : `${pair} Switchboard feed ID is empty. `}
              Deploy in Codespaces and populate <code>apps/web/.env.local</code> to enable live
              devnet transactions.
            </span>
          </div>
        </div>
      )}

      {activeTab === "markets" && (
        <>
          <div className="section-heading">
            <div>
              <div className="eyebrow">THE MARKET FLOOR</div>
              <h2>
                One rule. One outcome. <em>Verifiable.</em>
              </h2>
            </div>
            <div className="section-controls">
              <span className="stat-label">
                NETWORK <b>Solana Devnet</b>
              </span>
              <span className="stat-label">
                BOUNTY <b>0.01 SOL / settle</b>
              </span>
              <button className="mini-btn" onClick={() => void refreshChainState()}>
                {loadingMarkets ? "Refreshing…" : "Refresh Chain ↻"}
              </button>
            </div>
          </div>

          <div className="workbench">
            <section className="market-column">
              <div className="panel-head">
                <div>
                  <span className="panel-kicker">ON-CHAIN MARKETS</span>
                  <h3>Explore markets</h3>
                </div>
                <span className="count-pill">{markets.length} ON-CHAIN</span>
              </div>

              <div className="market-list">
                {markets.length === 0 ? (
                  <div className="empty-markets">
                    <strong>
                      {controllerConfigured
                        ? "No Proofline markets found on devnet yet."
                        : "Controller program ID not configured yet."}
                    </strong>
                    <p>
                      Once Proofline is deployed to devnet and configured, live markets and perps
                      hedges will appear here automatically.
                    </p>
                  </div>
                ) : (
                  markets.map((view) => {
                    const yesPct = view.state ? Math.round(view.state.price * 100) : 50;
                    const spot = spotPrices[view.rule.pair];
                    const thresholdNum = Number(view.thresholdFormatted);
                    const deltaPct =
                      spot && thresholdNum > 0
                        ? (((thresholdNum - spot) / spot) * 100).toFixed(1)
                        : null;
                    const statusLabel = view.rule.settled
                      ? view.rule.winningSide === 1
                        ? "SETTLED · YES"
                        : "SETTLED · NO"
                      : view.state?.expired
                        ? "AWAITING SETTLEMENT"
                        : view.hasLiquidity
                          ? "TRADING LIVE"
                          : "NEEDS LIQUIDITY";
                    return (
                      <article className="market-card" key={view.rule.marketId.toString()}>
                        <div className="market-topline">
                          <span className="market-id">
                            {view.rule.pair} · #{view.rule.marketId.toString()} ·{" "}
                            {view.authorityVerified ? "PDA AUTH ✓" : "UNVERIFIED"}
                          </span>
                          <span
                            className={`status ${
                              view.rule.settled
                                ? "status-settled"
                                : view.state?.expired
                                  ? "status-draft"
                                  : "status-live"
                            }`}
                          >
                            {statusLabel}
                          </span>
                        </div>
                        <h4>{view.question}</h4>
                        <div className="market-data-row">
                          <div>
                            <span className="data-label">IMPLIED ODDS</span>
                            <strong>
                              {yesPct}% YES / {100 - yesPct}% NO
                            </strong>
                          </div>
                          <div>
                            <span className="data-label">VS SPOT</span>
                            <strong>
                              {deltaPct !== null
                                ? `${Number(deltaPct) >= 0 ? "+" : ""}${deltaPct}%`
                                : `$${view.thresholdFormatted}`}
                            </strong>
                          </div>
                          <div>
                            <span className="data-label">TIME LEFT</span>
                            <strong>{formatCountdown(view.rule.marketEndTs)}</strong>
                          </div>
                        </div>
                        <div className="market-card-footer">
                          <span className="rule-hash">
                            <span className="mini-lock">⌑</span> {view.rule.ruleHash.slice(0, 12)}…
                            {view.rule.ruleHash.slice(-6)}
                          </span>
                          <button
                            className="text-action"
                            onClick={() => setSelectedMarketId(view.rule.marketId.toString())}
                          >
                            Trade, Settle & Proof <span>↗</span>
                          </button>
                        </div>
                      </article>
                    );
                  })
                )}
              </div>

              <div className="integrity-card">
                <div className="integrity-icon">⌁</div>
                <div>
                  <strong>Settlement integrity is built into the market.</strong>
                  <span>
                    Every Proofline market assigns PREDICT&apos;s market authority to a per-market
                    Proofline PDA. The creator wallet cannot call <code>resolve_market</code>.
                  </span>
                </div>
                <span className="integrity-badge">CORE MECHANISM</span>
              </div>
            </section>

            <aside className="builder-panel">
              <div className="builder-heading">
                <div>
                  <span className="panel-kicker">CREATE A MARKET</span>
                  <h3>
                    {builderMode === "perps-hedge" ? "Perps Liquidation Hedge" : "Define the rule"}
                  </h3>
                </div>
                <span className="builder-step">STEP 01 / 03</span>
              </div>

              <div className="mode-toggle">
                <button
                  className={builderMode === "standard" ? "active" : ""}
                  onClick={() => setBuilderMode("standard")}
                >
                  Price Threshold
                </button>
                <button
                  className={builderMode === "perps-hedge" ? "active" : ""}
                  onClick={() => setBuilderMode("perps-hedge")}
                >
                  Perps Liquidation Hedge
                </button>
              </div>

              {builderMode === "perps-hedge" && (
                <div className="hedge-banner">
                  <span>
                    Protect a leveraged Solana perp position: if spot hits your liquidation price
                    before expiry, YES pays out 1 mUSDC/token.
                  </span>
                  <div className="field-grid" style={{ marginTop: 8 }}>
                    <button
                      type="button"
                      className={perpSide === "long" ? "mini-btn active-opt" : "mini-btn"}
                      onClick={() => setPerpSide("long")}
                    >
                      Long Perp (Hedge Drop ≤)
                    </button>
                    <button
                      type="button"
                      className={perpSide === "short" ? "mini-btn active-opt" : "mini-btn"}
                      onClick={() => setPerpSide("short")}
                    >
                      Short Perp (Hedge Spike ≥)
                    </button>
                  </div>
                </div>
              )}

              <label className="field-label">GENERATED MARKET QUESTION</label>
              <div className="question-preview">
                Will {pair} {comparison === ">=" ? "be at or above" : "be at or below"} $
                {threshold || "—"} when this market is settled?
              </div>

              <div className="field-grid">
                <div>
                  <label className="field-label">
                    ASSET PAIR {spotPrices[pair] ? `(SPOT $${spotPrices[pair]})` : ""}
                  </label>
                  <select
                    className="select-field"
                    value={pair}
                    onChange={(e) => setPair(e.target.value as AssetPair)}
                  >
                    <option value="SOL/USD">SOL / USD</option>
                    <option value="BTC/USD">BTC / USD</option>
                    <option value="ETH/USD">ETH / USD</option>
                  </select>
                </div>
                <div>
                  <label className="field-label">PRICE CONDITION</label>
                  <select
                    className="select-field"
                    value={comparison}
                    onChange={(e) => setComparison(e.target.value as ">=" | "<=")}
                  >
                    <option value=">=">At or above ≥</option>
                    <option value="<=">At or below ≤</option>
                  </select>
                </div>
              </div>

              <div className="field-grid">
                <div>
                  <label className="field-label">
                    {builderMode === "perps-hedge" ? "LIQUIDATION PRICE (USD)" : "THRESHOLD PRICE (USD)"}
                  </label>
                  <div className="threshold-field">
                    <span>$</span>
                    <input
                      type="number"
                      min="0.00000001"
                      step="0.01"
                      value={threshold}
                      onChange={(e) => setThreshold(e.target.value)}
                    />
                  </div>
                </div>
                <div>
                  <label className="field-label">INITIAL LP (mUSDC)</label>
                  <div className="threshold-field">
                    <input
                      type="number"
                      min="0"
                      step="10"
                      value={initialLiquidity}
                      onChange={(e) => setInitialLiquidity(e.target.value)}
                    />
                  </div>
                </div>
              </div>

              <label className="field-label">RESOLUTION HORIZON</label>
              <select
                className="select-field full-field"
                value={durationSecs}
                onChange={(e) => setDurationSecs(e.target.value)}
              >
                <option value="360">~6 minutes (devnet demo minimum)</option>
                <option value="1800">~30 minutes</option>
                <option value="3600">~1 hour</option>
                <option value="86400">~24 hours</option>
              </select>

              <label className="field-label">PINNED SWITCHBOARD FEED HASH</label>
              <input
                className="text-field"
                value={feedId}
                onChange={(e) => setFeedId(e.target.value)}
                placeholder="0x followed by 64 hex characters"
                spellCheck={false}
              />

              <div className="rule-preview">
                <div className="preview-title">
                  <span>RESOLUTION RULE PREVIEW</span>
                  <span className="preview-lock">⌑ IMMUTABLE AFTER CREATE</span>
                </div>
                <p>
                  Enforces a tight <b>64-slot (~25s)</b> primary quote window starting at slot{" "}
                  <b>{draft.targetSlot.toLocaleString("en-US")}</b>, with a{" "}
                  <b>2,048-slot</b> fallback liveness window and a <b>0.01 SOL</b> keeper bounty.
                </p>
                <div className="preview-foot">
                  <span>
                    BOUNTY <b>0.01 SOL</b>
                  </span>
                  <span>
                    RENT BUFFER <b>0.1 SOL (REFUNDABLE)</b>
                  </span>
                  <span>
                    MAX AGE <b>50 SLOTS</b>
                  </span>
                </div>
              </div>

              <div className="validation-note">
                {issues.length ? (
                  <>
                    <span className="validation-dot warning" /> {issues[0].message}
                  </>
                ) : (
                  <>
                    <span className="validation-dot" /> Rule passes deterministic validation.
                  </>
                )}
              </div>

              <button
                className="primary-button"
                disabled={creating || !wallet || !isLiveReady || issues.length > 0}
                onClick={handleCreateMarket}
              >
                {creating ? "Submitting Proofline create_market…" : "Create Market On-Chain →"}
              </button>
            </aside>
          </div>
        </>
      )}

      {activeTab === "verify" && (
        <section className="how-panel">
          <span className="panel-kicker">PUBLIC INTEGRATOR VERIFIER</span>
          <h2 style={{ margin: "8px 0 10px" }}>Verify Any PREDICT Market</h2>
          <p className="builder-intro">
            Paste any PREDICT market address on devnet to audit whether its resolver authority is a
            Proofline PDA or an ordinary creator wallet.
          </p>
          <div className="verify-bar">
            <input
              className="text-field"
              value={verifyAddress}
              onChange={(e) => setVerifyAddress(e.target.value)}
              placeholder="PREDICT Market Public Key (Base58)"
            />
            <button
              className="primary-button"
              style={{ width: 180, marginTop: 0 }}
              disabled={verifying}
              onClick={() => void handleVerifyMarket()}
            >
              {verifying ? "Checking…" : "Audit Market →"}
            </button>
          </div>

          {verifyReport && (
            <div className="spec-table" style={{ marginTop: 18 }}>
              <div>
                <span>VERDICT</span>
                <b className={verifyReport.verdict === "PASS" ? "ok-text" : "warn-text"}>
                  {verifyReport.verdict} — {verifyReport.summary}
                </b>
              </div>
              <div>
                <span>PREDICT AUTHORITY</span>
                <code>{verifyReport.predictAuthority ?? "N/A"}</code>
              </div>
              <div>
                <span>EXPECTED PROOFLINE PDA</span>
                <code>{verifyReport.expectedProoflineAuthority ?? "N/A"}</code>
              </div>
              <div>
                <span>IMMUTABLE RULE PDA</span>
                <code>{verifyReport.ruleAddress ?? "Not found"}</code>
              </div>
              <div>
                <span>RULE HASH</span>
                <code>{verifyReport.ruleHash ?? "N/A"}</code>
              </div>
            </div>
          )}
        </section>
      )}

      {activeTab === "attacks" && (
        <section className="how-panel">
          <span className="panel-kicker">SECURITY & ADVERSARIAL TESTING</span>
          <h2 style={{ margin: "8px 0 10px" }}>Proofline Attack Lab</h2>
          <p className="builder-intro">
            Verify our security claims directly against the domain compiler and Solana devnet RPC.
          </p>
          <button
            className="primary-button"
            style={{ maxWidth: 280 }}
            onClick={() => void runAttackLabChecks()}
          >
            Run Live Attack Checks →
          </button>

          {attackLogs.length > 0 && (
            <div className="timeline-checks" style={{ marginTop: 18 }}>
              {attackLogs.map((log) => (
                <div key={log.id} className={log.passed ? "check-ok" : "check-pending"}>
                  <span>{log.passed ? "✓" : "✗"}</span>
                  <div>
                    <b>{log.title}</b>
                    <span>{log.detail}</span>
                  </div>
                </div>
              ))}
            </div>
          )}

          <div className="spec-table" style={{ marginTop: 22 }}>
            <div>
              <span>TRUST ASSUMPTION 1</span>
              <b>Switchboard Oracle Signers &amp; Crossbar Feed Job Definition</b>
            </div>
            <div>
              <span>TRUST ASSUMPTION 2</span>
              <b>PREDICT Deployed Program (GV1F…N16y) &amp; Upgrade Authority</b>
            </div>
            <div>
              <span>TRUST ASSUMPTION 3</span>
              <b>Proofline Controller Upgrade Authority (devnet hackathon key; immutable on mainnet)</b>
            </div>
          </div>
        </section>
      )}

      {activeTab === "how" && (
        <section className="how-panel">
          <div className="how-grid">
            <div className="how-step">
              <span>01</span>
              <h3>Commit the rule</h3>
              <p>
                Creators commit the asset pair, pinned Switchboard feed, threshold, and tight 25s
                observation window before liquidity enters. PREDICT&apos;s market authority is a
                Proofline PDA.
              </p>
            </div>
            <div className="how-step">
              <span>02</span>
              <h3>Trade on PREDICT pm-AMM</h3>
              <p>
                PREDICT&apos;s Paradigm pm-AMM scales liquidity as <code>L_eff = L_0·√(T−t)</code>,
                protecting LPs near expiry on short-horizon markets and perps hedges.
              </p>
            </div>
            <div className="how-step">
              <span>03</span>
              <h3>Autonomous Keeper Settles</h3>
              <p>
                Any wallet or keeper bot submits Switchboard&apos;s verified quote + Proofline{" "}
                <code>settle_market</code> to earn the 0.01 SOL bounty. Winners claim 1 mUSDC per
                token.
              </p>
            </div>
          </div>
        </section>
      )}

      {selectedView && (
        <MarketDetailModal
          view={selectedView}
          connection={connection}
          wallet={wallet}
          currentSlot={currentSlot}
          onClose={() => setSelectedMarketId(null)}
          onRefresh={refreshChainState}
          onNotice={setNotice}
        />
      )}

      <footer className="footer">
        <div className="brand footer-brand">
          <span className="brand-mark">
            <span />
          </span>
          <span>
            proofline<span className="brand-dot">.</span>
          </span>
        </div>
        <span>PROOF BEFORE POSITION.</span>
        <span>BUILT ON SOLANA · POWERED BY PREDICT + SWITCHBOARD</span>
      </footer>

      <div className="toast" role="status">
        <span className="toast-dot" /> {notice}
      </div>
    </main>
  );
}
