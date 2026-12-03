# Main-Track Judging Demo

## 90-Second Story

Prediction markets make users take a position on an event, but most implementations leave final resolution to a creator or admin multisig. Proofline commits the resolution rule on-chain before trading begins, assigns PREDICT's market authority to a Proofline-controlled PDA, and settles permissionlessly using Switchboard cryptographic oracle evidence.

## Step-by-Step Judge Flow (Zero Wallet Setup Required)

Judges can test the entire lifecycle in-browser on **Solana Devnet** using the built-in **1-Tap Burner Wallets** (or Phantom/Solflare):

1. **Connect & Fund Burner A (Creator / Trader)**
   - Click **1-Tap Burner A** in the top bar.
   - Click **+Faucet** to receive `1,000 mUSDC` and `0.2 SOL` on devnet from the PREDICT faucet.

2. **Create a SOL/USD Threshold Market**
   - In the **Define the rule** panel, select `At or above >=`, enter a threshold (e.g., `$200`), set duration to `~6 minutes (devnet demo minimum)`, and initial LP `50 mUSDC`.
   - Click **Create Market On-Chain ->**.
   - Proofline's `create_market` instruction commits the immutable `ResolutionRule` PDA and CPI-calls PREDICT `initialize_market` with `[b"market-authority", market_id]` as the market authority.

3. **Verify Authority & Prove Creator Cannot Resolve**
   - Click **Trade, Settle & Proof** on the newly created market card.
   - Open the **Rule & Authority Proof** tab.
   - Confirm `market.authority == Proofline PDA` and `creator != marketAuthority`.
   - Click **Run Creator-Resolve Negative Test** to simulate the creator calling PREDICT `resolve_market` directly; observe PREDICT rejects it (`Unauthorized`).

4. **Trade YES / NO on PREDICT pm-AMM**
   - Open the **Trade & Liquidity** tab.
   - Swap `5 mUSDC` for `YES` (or `NO`) using live `quoteSwap` pricing with 2% fee and 1.5% slippage protection.

5. **Switch to Burner B & Settle Permissionlessly**
   - After the 5-minute market expiry and target slot are reached, click **Switch Burner B** in the top bar and click **+Faucet** for gas.
   - Open the **Settle (Permissionless)** tab and click **Fetch Switchboard Quote & Settle Market ->**.
   - Switchboard's managed update + Proofline's `settle_market` execute atomically from **Burner B** (not the creator).

6. **Inspect On-Chain Proof Receipt & Claim Winnings**
   - The **On-Chain Receipt** tab displays the confirmed `ResolutionRule` state: observed SOL/USD price, committed threshold, oracle signed slot, winning outcome, settler wallet, feed ID, and rule hash, with Solscan devnet links.
   - Switch back to **Burner A** and click **Claim Winnings through PREDICT ->** to redeem winning tokens for `1 mUSDC` each.

## The One Sentence Judges Should Remember

> "Proofline makes the market's resolution rule enforceable before anyone trades, so the market creator cannot choose the winner afterwards."
