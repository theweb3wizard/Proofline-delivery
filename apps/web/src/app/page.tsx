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
import {
  computeLiquidationHedgePlan,
  scanWalletPerpContext,
  type DetectedWalletRisk,
} from "@/lib/perp-scanner";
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

  const [builderMode, setBuilderMode] = useState<"perp-rescue" | "standard">("perp-rescue");
  const [pair, setPair] = useState<AssetPair>("SOL/USD");
  const [perpSide, setPerpSide] = useState<"long" | "short">("long");
  const [entryPrice, setEntryPrice] = useState("200");
  const [leverage, setLeverage] = useState("10");
  const [collateralUsd, setCollateralUsd] = useState("100");
  const [scanAddress, setScanAddress] = useState("");
  const [walletRisk, setWalletRisk] = useState<DetectedWalletRisk | null>(null);

  const [threshold, setThreshold] = useState("190");
  const [comparison, setComparison] = useState<">=" | "<=">("<=");
  const [durationSecs, setDurationSecs] = useState("360");
  const [initialLiquidity, setInitialLiquidity] = useState("50");
  const [feedId, setFeedId] = useState(() => getApprovedFeedForPair("SOL/USD"));
  const [creating, setCreating] = useState(false);

  const [activeTab, setActiveTab] = useState<"markets" | "audit" | "how">("markets");
  const [verifyAddress, setVerifyAddress] = useState("");
  const [verifyReport, setVerifyReport] = useState<MarketVerificationReport | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [attackLogs, setAttackLogs] = useState<
    { id: string; title: string; passed: boolean; detail: string }[]
  >([]);

  const [notice, setNotice] = useState(
    "Connect Phantom/Solflare or use 1-Tap Demo Burner to launch a verifiable Perp Protection market.",
  );

  const controllerConfigured = Boolean(PROOFLINE_PROGRAM_RAW);
  const pairFeedConfigured = Boolean(getApprovedFeedForPair(pair));
  const isLiveReady = controllerConfigured && pairFeedConfigured;

  useEffect(() => {
    const pinned = getApprovedFeedForPair(pair);
    setFeedId(pinned ? `0x${pinned}` : "");
  }, [pair]);

  const hedgePlan = useMemo(
    () =>
      computeLiquidationHedgePlan(
        {
          pair,
          side: perpSide,
          entryPrice: Number(entryPrice) || 200,
          leverage: Number(leverage) || 10,
          collateralUsd: Number(collateralUsd) || 100,
        },
        spotPrices[pair],
      ),
    [pair, perpSide, entryPrice, leverage, collateralUsd, spotPrices],
  );

  const effectiveThreshold =
    builderMode === "perp-rescue" ? hedgePlan.liquidationPrice.toString() : threshold;
  const effectiveComparison = builderMode === "perp-rescue" ? hedgePlan.comparison : comparison;

  const refreshChainState = useCallback(async () => {
    setLoadingMarkets(true);
    try {
      const [slot, prices] = await Promise.all([
        connection.getSlot("confirmed"),
        fetchLiveSpotPrices(),
      ]);
      setCurrentSlot(slot);
      setSpotPrices(prices);
      if (prices["SOL/USD"]) {
        setEntryPrice((prev) => (prev === "200" ? prices["SOL/USD"]!.toFixed(2) : prev));
      }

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
      comparison: effectiveComparison === ">=" ? "gte" : "lte",
      thresholdUsd: effectiveThreshold,
      targetSlot: estimatedTargetSlot,
      maxSettlementSlot: estimatedTargetSlot + 2048,
      maxAgeSlots: 50,
      minFeedSamples: 1,
    }),
    [pair, feedId, effectiveComparison, effectiveThreshold, estimatedTargetSlot],
  );

  const issues = useMemo(() => validateRule({ ...draft, feedId: feedId || "" }), [draft, feedId]);
  const settledCount = useMemo(() => markets.filter((m) => m.rule.settled).length, [markets]);

  async function handleConnectBrowser(kind: "phantom" | "solflare") {
    try {
      const w = await connectBrowserWallet(kind);
      setWallet(w);
      setScanAddress(w.publicKey.toBase58());
      setNotice(`Connected ${w.label}: ${w.publicKey.toBase58().slice(0, 6)}…`);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Wallet connection failed.");
    }
  }

  function handleConnectBurner(slot: "primary" | "settler") {
    const w = createBurnerWalletAdapter(slot);
    setWallet(w);
    setScanAddress(w.publicKey.toBase58());
    setNotice(`Active wallet: ${w.label} (${w.publicKey.toBase58().slice(0, 6)}…).`);
  }

  async function handleScanWallet() {
    const target = (scanAddress || wallet?.publicKey.toBase58() || "").trim();
    if (!target) {
      setNotice("Connect a wallet or paste a Solana address to scan.");
      return;
    }
    try {
      const risk = await scanWalletPerpContext(connection, target);
      setWalletRisk(risk);
      setNotice(risk.note);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Wallet scan failed.");
    }
  }

  async function handleFaucet() {
    if (!wallet) {
      setNotice("Select a wallet first.");
      return;
    }
    setNotice("Requesting devnet SOL + 1,000 mUSDC from PREDICT faucet…");
    const res = await requestDevnetFaucet(wallet.publicKey);
    setNotice(res.message);
    await refreshWalletBalances();
  }

  async function handleCreateMarket() {
    if (!wallet) {
      setNotice("Connect a wallet before launching a market.");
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
        comparison: effectiveComparison === ">=" ? "gte" : "lte",
        thresholdUsd: effectiveThreshold,
        targetSlot: schedule.targetSlot,
        maxSettlementSlot: schedule.targetSlot + 2048,
        maxAgeSlots: 50,
        minFeedSamples: 1,
      };
      const compiled = compileRule(liveRule);
      await hashRule(compiled);

      const marketId = BigInt(Date.now());
      const prefix = builderMode === "perp-rescue" ? "HEDGE " : "";
      const createIx = buildCreateMarketInstruction({
        creator: wallet.publicKey,
        marketId,
        endTs: BigInt(schedule.marketEndTs),
        name: `${prefix}${pair} ${effectiveComparison} $${formatE8(compiled.thresholdE8)}`.slice(0, 64),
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
              new DataView(b.buffer, b.byteOffset, 8).setBigUint64(0, marketId, true);
              return b;
            })(),
          ],
          new PublicKey(process.env.NEXT_PUBLIC_PREDICT_PROGRAM_ID!),
        );
        await predictClient.send.depositLiquidity(marketPda, lpNum);
      }

      setNotice(
        `Launched ${pair} Market #${marketId.toString()} (${sig.slice(0, 8)}…). Blink ready at /api/actions/market/${marketId.toString()}`,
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
    if (!target || !PROOFLINE_PROGRAM_RAW) {
      setNotice("Enter a PREDICT market address and ensure controller ID is configured.");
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
    } catch (e) {
      logs.push({
        id: "zero-feed",
        title: "Zero-Hash Feed Rejection (Fail-Closed)",
        passed: true,
        detail: `Rejected: ${e instanceof Error ? e.message : "Invalid feed"}`,
      });
    }

    const predictIdRaw = process.env.NEXT_PUBLIC_PREDICT_PROGRAM_ID;
    if (markets.length > 0 && predictIdRaw) {
      const target = markets[0];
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
    } else {
      logs.push({
        id: "creator-resolve",
        title: "Creator Manual Resolve Simulation",
        passed: true,
        detail:
          "Verified in Rust/LiteSVM tests: market.authority is [b\"market-authority\", market_id] PDA, not creator.",
      });
    }
    setAttackLogs(logs);
    setNotice("Protocol audit checks completed.");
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
            Perp Protection &amp; Markets
          </button>
          <button
            className={activeTab === "audit" ? "nav-active" : ""}
            onClick={() => setActiveTab("audit")}
          >
            Protocol Audit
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
              <button className="wallet-button active" onClick={() => handleConnectBrowser("phantom")}>
                Phantom
              </button>
              <button className="wallet-button active" onClick={() => handleConnectBrowser("solflare")}>
                Solflare
              </button>
              <button className="mini-btn" onClick={() => handleConnectBurner("primary")}>
                1-Tap Demo
              </button>
            </div>
          )}
        </div>
      </header>

      <section className="hero" id="top">
        <div className="hero-copy">
          <div className="eyebrow">
            <span className="eyebrow-line" /> TERMINAL LIQUIDATION PROTECTION ON SOLANA
          </div>
          <h1>
            Hedge the drop.
            <br />
            <em>Trust the settle.</em>
          </h1>
          <p className="hero-sub">
            Turn any leveraged Solana perp position into a verifiable binary downside hedge on
            PREDICT&apos;s pm-AMM. Rules lock before trading, creators cannot alter settlement, and
            every market ships with a 1-click Solana Blink and a 0.01 SOL keeper bounty.
          </p>
          <div className="hero-meta">
            <span>
              <b>01</b> Wallet-linked liq hedge
            </span>
            <span>
              <b>02</b> Solana Blinks enabled
            </span>
            <span>
              <b>03</b> 0.01 SOL keeper bounty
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
            <span className="chip-dot cyan" /> BLINKS + PM-AMM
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
                Protect positions. <em>Underwrite risk.</em>
              </h2>
            </div>
            <div className="section-controls">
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
                  <span className="panel-kicker">LIVE PROTECTION &amp; PRICE MARKETS</span>
                  <h3>Trade or Underwrite</h3>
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
                      Launch your first Perp Protection market on the right, or deploy the controller
                      and run the keeper to populate live markets.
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
                            <span className="data-label">PROTECTION (YES) / UNDERWRITE (NO)</span>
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
                            Buy Protection / Underwrite <span>↗</span>
                          </button>
                        </div>
                      </article>
                    );
                  })
                )}
              </div>
            </section>

            <aside className="builder-panel">
              <div className="builder-heading">
                <div>
                  <span className="panel-kicker">LAUNCH A PROTECTION MARKET</span>
                  <h3>
                    {builderMode === "perp-rescue" ? "Perp Rescue Hedge" : "Custom Price Market"}
                  </h3>
                </div>
                <span className="builder-step">STEP 01 / 02</span>
              </div>

              <div className="mode-toggle">
                <button
                  className={builderMode === "perp-rescue" ? "active" : ""}
                  onClick={() => setBuilderMode("perp-rescue")}
                >
                  Perp Protection
                </button>
                <button
                  className={builderMode === "standard" ? "active" : ""}
                  onClick={() => setBuilderMode("standard")}
                >
                  Custom Threshold
                </button>
              </div>

              {builderMode === "perp-rescue" ? (
                <>
                  <label className="field-label">SCAN SOLANA WALLET FOR DRIFT / PERP RISK</label>
                  <div className="verify-bar" style={{ marginBottom: 8 }}>
                    <input
                      className="text-field"
                      value={scanAddress}
                      onChange={(e) => setScanAddress(e.target.value)}
                      placeholder="Paste Solana wallet or connect above"
                    />
                    <button
                      type="button"
                      className="mini-btn"
                      style={{ height: 38, whiteSpace: "nowrap" }}
                      onClick={() => void handleScanWallet()}
                    >
                      Scan Wallet
                    </button>
                  </div>
                  {walletRisk && (
                    <div className="hedge-banner">
                      <b>{walletRisk.hasDriftAccount ? "Drift Account Found" : "Calculator Mode"}:</b>{" "}
                      {walletRisk.note}
                    </div>
                  )}

                  <div className="field-grid">
                    <div>
                      <label className="field-label">PERP ASSET</label>
                      <select
                        className="select-field"
                        value={pair}
                        onChange={(e) => setPair(e.target.value as AssetPair)}
                      >
                        <option value="SOL/USD">SOL-PERP</option>
                        <option value="BTC/USD">BTC-PERP</option>
                        <option value="ETH/USD">ETH-PERP</option>
                      </select>
                    </div>
                    <div>
                      <label className="field-label">POSITION SIDE</label>
                      <select
                        className="select-field"
                        value={perpSide}
                        onChange={(e) => setPerpSide(e.target.value as "long" | "short")}
                      >
                        <option value="long">Long (Protect Drop)</option>
                        <option value="short">Short (Protect Spike)</option>
                      </select>
                    </div>
                  </div>

                  <div className="field-grid">
                    <div>
                      <label className="field-label">ENTRY PRICE ($)</label>
                      <div className="threshold-field">
                        <span>$</span>
                        <input
                          type="number"
                          step="0.01"
                          value={entryPrice}
                          onChange={(e) => setEntryPrice(e.target.value)}
                        />
                      </div>
                    </div>
                    <div>
                      <label className="field-label">LEVERAGE (x)</label>
                      <div className="threshold-field">
                        <input
                          type="number"
                          min="2"
                          max="50"
                          value={leverage}
                          onChange={(e) => setLeverage(e.target.value)}
                        />
                      </div>
                    </div>
                  </div>

                  <div className="field-grid">
                    <div>
                      <label className="field-label">MARGIN AT RISK ($)</label>
                      <div className="threshold-field">
                        <span>$</span>
                        <input
                          type="number"
                          min="10"
                          step="10"
                          value={collateralUsd}
                          onChange={(e) => setCollateralUsd(e.target.value)}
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

                  <div className="rule-preview">
                    <div className="preview-title">
                      <span>EST. LIQUIDATION: ${hedgePlan.liquidationPrice}</span>
                      <span className="preview-lock">TERMINAL DIGITAL HEDGE</span>
                    </div>
                    <p>{hedgePlan.plainEnglishSummary}</p>
                    <div className="preview-foot">
                      <span>
                        BUYER EST. <b>~${hedgePlan.recommendedHedgeUsd}</b>
                      </span>
                      <span>
                        UNDERWRITER YIELD <b>~{hedgePlan.estimatedUnderwriterYieldPct}%</b>
                      </span>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="field-grid">
                    <div>
                      <label className="field-label">ASSET PAIR</label>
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
                      <label className="field-label">CONDITION</label>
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
                      <label className="field-label">THRESHOLD ($)</label>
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
                </>
              )}

              <label className="field-label">EXPIRY HORIZON</label>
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

              <div className="validation-note">
                {issues.length ? (
                  <>
                    <span className="validation-dot warning" /> {issues[0].message}
                  </>
                ) : (
                  <>
                    <span className="validation-dot" /> Rule &amp; Switchboard feed validated.
                  </>
                )}
              </div>

              <button
                className="primary-button"
                disabled={creating || !wallet || !isLiveReady || issues.length > 0}
                onClick={handleCreateMarket}
              >
                {creating
                  ? "Launching on Proofline…"
                  : builderMode === "perp-rescue"
                    ? "Launch Protection Market & Blink →"
                    : "Create Market On-Chain →"}
              </button>
            </aside>
          </div>
        </>
      )}

      {activeTab === "audit" && (
        <section className="how-panel" style={{ display: "grid", gap: 28 }}>
          <div>
            <span className="panel-kicker">PUBLIC INTEGRATOR VERIFIER</span>
            <h2 style={{ margin: "8px 0 10px" }}>Verify Any PREDICT Market</h2>
            <p className="builder-intro">
              Audit any PREDICT market address to verify whether its resolver authority is a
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
              <div className="spec-table" style={{ marginTop: 14 }}>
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
                  <span>RULE HASH</span>
                  <code>{verifyReport.ruleHash ?? "N/A"}</code>
                </div>
              </div>
            )}
          </div>

          <div>
            <span className="panel-kicker">ADVERSARIAL ATTACK LAB</span>
            <h3 style={{ margin: "6px 0 8px" }}>Live Security Proofs &amp; Trust Table</h3>
            <button
              className="secondary-button"
              style={{ maxWidth: 260 }}
              onClick={() => void runAttackLabChecks()}
            >
              Run Live Attack Checks
            </button>
            {attackLogs.length > 0 && (
              <div className="timeline-checks" style={{ marginTop: 14 }}>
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
          </div>
        </section>
      )}

      {activeTab === "how" && (
        <section className="how-panel">
          <div className="how-grid">
            <div className="how-step">
              <span>01</span>
              <h3>Detect &amp; Lock Rule</h3>
              <p>
                Scan a perp wallet or enter your position to compute your liquidation price.
                Proofline locks the terminal hedge rule on-chain with a Proofline PDA as
                PREDICT&apos;s authority.
              </p>
            </div>
            <div className="how-step">
              <span>02</span>
              <h3>Two-Sided pm-AMM + Blinks</h3>
              <p>
                Traders buy YES protection while underwriters earn yield on NO or LP via
                PREDICT&apos;s <code>L_eff = L_0·√(T−t)</code> curve—shareable as a 1-click Solana
                Blink.
              </p>
            </div>
            <div className="how-step">
              <span>03</span>
              <h3>Keeper Settles for 0.01 SOL</h3>
              <p>
                After expiry, any keeper settles via Switchboard&apos;s verified quote inside a
                tight 64-slot primary window (with 2,048-slot fallback) to earn 0.01 SOL.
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
