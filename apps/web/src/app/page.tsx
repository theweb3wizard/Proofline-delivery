"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AnchorProvider } from "@anchor-lang/core";
import { Connection, PublicKey, Transaction } from "@solana/web3.js";
import {
  compileRule,
  formatE8,
  hashRule,
  validateRule,
  type ResolutionRuleDraft,
} from "@proofline/core";
import { MarketDetailModal } from "@/components/MarketDetailModal";
import { buildCreateMarketInstruction } from "@/lib/controller";
import {
  fetchAllProoflineMarkets,
  fetchWalletBalances,
  type ProoflineMarketView,
  type WalletBalances,
} from "@/lib/markets";
import { createReadOnlyPredictClient, createPredictClient } from "@/lib/predict";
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
const SWITCHBOARD_FEED_RAW = process.env.NEXT_PUBLIC_SWITCHBOARD_FEED_ID?.trim() || "";
const COLLATERAL_MINT_RAW =
  process.env.NEXT_PUBLIC_PREDICT_COLLATERAL_MINT?.trim() ||
  "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ";

export default function Home() {
  const connection = useMemo(() => new Connection(DEFAULT_RPC, "confirmed"), []);

  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [balances, setBalances] = useState<WalletBalances | null>(null);
  const [currentSlot, setCurrentSlot] = useState<number | null>(null);
  const [markets, setMarkets] = useState<ProoflineMarketView[]>([]);
  const [selectedMarketId, setSelectedMarketId] = useState<string | null>(null);
  const [loadingMarkets, setLoadingMarkets] = useState(false);

  const [threshold, setThreshold] = useState("200");
  const [comparison, setComparison] = useState<">=" | "<=">(">=");
  const [durationSecs, setDurationSecs] = useState("360");
  const [initialLiquidity, setInitialLiquidity] = useState("50");
  const [feedId, setFeedId] = useState(SWITCHBOARD_FEED_RAW);
  const [creating, setCreating] = useState(false);

  const [activeTab, setActiveTab] = useState<"markets" | "how">("markets");
  const [notice, setNotice] = useState(
    "Connect Phantom, Solflare, or a 1-Tap Devnet Burner to create, trade, and settle markets.",
  );

  const controllerConfigured = Boolean(PROOFLINE_PROGRAM_RAW);
  const feedConfigured = Boolean(SWITCHBOARD_FEED_RAW);
  const isLiveReady = controllerConfigured && feedConfigured;

  const refreshChainState = useCallback(async () => {
    setLoadingMarkets(true);
    try {
      const slot = await connection.getSlot("confirmed");
      setCurrentSlot(slot);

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
      pair: "SOL/USD",
      feedId,
      comparison: comparison === ">=" ? "gte" : "lte",
      thresholdUsd: threshold,
      targetSlot: estimatedTargetSlot,
      maxSettlementSlot: estimatedTargetSlot + 512,
      maxAgeSlots: 50,
      minFeedSamples: 1,
    }),
    [feedId, comparison, threshold, estimatedTargetSlot],
  );

  const issues = useMemo(() => validateRule({ ...draft, feedId: feedId || "" }), [draft, feedId]);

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
        "Deploy Proofline to devnet and set NEXT_PUBLIC_PROOFLINE_PROGRAM_ID + NEXT_PUBLIC_SWITCHBOARD_FEED_ID in .env.local.",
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
        pair: "SOL/USD",
        feedId,
        comparison: comparison === ">=" ? "gte" : "lte",
        thresholdUsd: threshold,
        targetSlot: schedule.targetSlot,
        maxSettlementSlot: schedule.maxSettlementSlot,
        maxAgeSlots: 50,
        minFeedSamples: 1,
      };
      const compiled = compileRule(liveRule);
      await hashRule(compiled);

      const marketId = BigInt(Date.now());
      const createIx = buildCreateMarketInstruction({
        creator: wallet.publicKey,
        marketId,
        endTs: BigInt(schedule.marketEndTs),
        name: `SOL/USD ${comparison} $${formatE8(compiled.thresholdE8)}`,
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
          [Buffer.from("market"), (() => {
            const b = Buffer.alloc(8);
            b.writeBigUInt64LE(marketId);
            return b;
          })()],
          new PublicKey(process.env.NEXT_PUBLIC_PREDICT_PROGRAM_ID!),
        );
        await predictClient.send.depositLiquidity(marketPda, lpNum);
      }

      setNotice(
        `Created Market #${marketId.toString()} with Proofline PDA authority (${sig.slice(0, 8)}…).`,
      );
      await Promise.all([refreshChainState(), refreshWalletBalances()]);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Market creation failed.");
    } finally {
      setCreating(false);
    }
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
            className={activeTab === "how" ? "nav-active" : ""}
            onClick={() => setActiveTab("how")}
          >
            How it works
          </button>
          <a href="https://predict-pm-amm.dev/hackathon.md" target="_blank" rel="noreferrer">
            Builder docs ↗
          </a>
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
                title="Switch between Creator/Trader and Settler wallets to test permissionless settlement"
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
            <span className="eyebrow-line" /> PREDICTION MARKETS, WITH THE RULES UP FRONT
          </div>
          <h1>
            Proof before
            <br />
            <em>position.</em>
          </h1>
          <p className="hero-sub">
            Markets should not ask traders to trust an administrator after the outcome is known.
            Proofline commits the rule before trading, delegates PREDICT market authority to a
            program PDA, and settles permissionlessly from Switchboard evidence.
          </p>
          <div className="hero-meta">
            <span>
              <b>01</b> Rules locked first
            </span>
            <span>
              <b>02</b> Oracle evidence verified
            </span>
            <span>
              <b>03</b> Anyone can settle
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

      {!isLiveReady && (
        <div className="preview-banner">
          <span className="banner-icon">i</span>
          <div>
            <strong>Devnet controller or Switchboard feed not yet configured</strong>
            <span>
              {controllerConfigured ? "Controller ID set. " : "NEXT_PUBLIC_PROOFLINE_PROGRAM_ID is empty. "}
              {feedConfigured ? "Feed ID set. " : "NEXT_PUBLIC_SWITCHBOARD_FEED_ID is empty. "}
              Deploy the Anchor program in Codespaces and populate <code>apps/web/.env.local</code>{" "}
              to enable live devnet market creation and settlement.
            </span>
          </div>
        </div>
      )}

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
            ORACLE <b>{feedConfigured ? "Switchboard Feed Pinned" : "Feed Not Configured"}</b>
          </span>
          <button className="mini-btn" onClick={() => void refreshChainState()}>
            {loadingMarkets ? "Refreshing…" : "Refresh Chain ↻"}
          </button>
        </div>
      </div>

      {activeTab === "markets" ? (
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
                    {controllerConfigured
                      ? "Create the first SOL/USD threshold market using the rule builder on the right."
                      : "Once Proofline is deployed to devnet and NEXT_PUBLIC_PROOFLINE_PROGRAM_ID is set, live on-chain markets will appear here automatically."}
                  </p>
                </div>
              ) : (
                markets.map((view) => {
                  const yesPct = view.state ? Math.round(view.state.price * 100) : 50;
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
                          MARKET #{view.rule.marketId.toString()} ·{" "}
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
                          <span className="data-label">TARGET SLOT</span>
                          <strong>{view.rule.targetSlot.toString()}</strong>
                        </div>
                        <div>
                          <span className="data-label">EXPIRES</span>
                          <strong>
                            {new Date(Number(view.rule.marketEndTs) * 1000).toLocaleTimeString()}
                          </strong>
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
                <h3>Define the rule</h3>
              </div>
              <span className="builder-step">STEP 01 / 03</span>
            </div>
            <p className="builder-intro">
              Market resolution rules are committed on-chain before liquidity is deposited and
              trading begins.
            </p>

            <label className="field-label">GENERATED MARKET QUESTION</label>
            <div className="question-preview">
              Will SOL/USD {comparison === ">=" ? "be at or above" : "be at or below"} $
              {threshold || "—"} when this market is settled?
            </div>

            <div className="field-grid">
              <div>
                <label className="field-label">ASSET PAIR</label>
                <div className="static-field">
                  <span className="sol-icon">S</span> SOL / USD{" "}
                  <span className="field-lock">LOCKED</span>
                </div>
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
                <label className="field-label">THRESHOLD PRICE (USD)</label>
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

            <label className="field-label">MARKET DURATION & TARGET SLOT</label>
            <select
              className="select-field full-field"
              value={durationSecs}
              onChange={(e) => setDurationSecs(e.target.value)}
            >
              <option value="360">~6 minutes (devnet demo minimum)</option>
              <option value="1800">~30 minutes</option>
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
                The first successful settlement transaction after expiry must supply a fresh, valid
                Switchboard quote signed from slot{" "}
                <b>{draft.targetSlot.toLocaleString("en-US")}</b> through{" "}
                <b>{draft.maxSettlementSlot.toLocaleString("en-US")}</b>. If SOL/USD is{" "}
                {comparison} ${threshold || "—"}, YES wins. Otherwise, NO wins.
              </p>
              <div className="preview-foot">
                <span>
                  MAX QUOTE AGE <b>50 SLOTS</b>
                </span>
                <span>
                  RENT BUFFER <b>0.1 SOL (REFUNDABLE)</b>
                </span>
                <span>
                  WINDOW <b>512 SLOTS</b>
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
            <p className="builder-disclaimer">
              Calls Proofline&apos;s <code>create_market</code> controller (never PREDICT&apos;s
              creator-authority path). Unused authority rent is refunded after settlement.
            </p>
          </aside>
        </div>
      ) : (
        <section className="how-panel">
          <div className="how-grid">
            <div className="how-step">
              <span>01</span>
              <h3>Commit the rule</h3>
              <p>
                The creator specifies the feed, threshold, target slot, quote freshness, and sample
                floor. Proofline stores the immutable <code>ResolutionRule</code> PDA and creates
                the PREDICT market with a Proofline PDA as authority.
              </p>
            </div>
            <div className="how-step">
              <span>02</span>
              <h3>Trade on PREDICT</h3>
              <p>
                Users deposit liquidity and trade YES/NO outcome tokens through PREDICT&apos;s
                unmodified pm-AMM. The creator cannot call <code>resolve_market</code>.
              </p>
            </div>
            <div className="how-step">
              <span>03</span>
              <h3>Verify and settle</h3>
              <p>
                After expiry and target slot, any wallet can bundle Switchboard&apos;s managed
                oracle update with Proofline&apos;s <code>settle_market</code>. Winners redeem
                directly through PREDICT.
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
