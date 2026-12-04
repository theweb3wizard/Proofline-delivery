import { NextRequest, NextResponse } from "next/server";
import { Connection, PublicKey, Transaction } from "@solana/web3.js";
import { AnchorProvider } from "@anchor-lang/core";
import { buildQuestion, formatE8 } from "@proofline/core";
import { deriveProoflineMarketAddresses } from "@/lib/addresses";
import { minOutput, quoteSwap } from "@/lib/pm-amm-helpers";
import { createReadOnlyPredictClient, createPredictClient } from "@/lib/predict";
import { decodeResolutionRule } from "@/lib/rule-account";
import { buildSettlementInstructionBundle } from "@/lib/switchboard";

const ACTION_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Content-Encoding, Accept-Encoding",
  "X-Action-Version": "2.1.3",
  "X-Blockchain-Ids": "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", // Solana Devnet
};

const RPC_URL = process.env.NEXT_PUBLIC_SOLANA_RPC_URL || "https://api.devnet.solana.com";

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: ACTION_HEADERS });
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const marketId = BigInt(id);
    const connection = new Connection(RPC_URL, "confirmed");
    const addresses = deriveProoflineMarketAddresses(marketId);

    const ruleInfo = await connection.getAccountInfo(addresses.rule, "confirmed");
    if (!ruleInfo) {
      return NextResponse.json(
        { error: `Proofline rule not found for market #${id}` },
        { status: 404, headers: ACTION_HEADERS },
      );
    }

    const rule = decodeResolutionRule(addresses.rule, Buffer.from(ruleInfo.data));
    const threshold = formatE8(rule.thresholdE8.toString());
    const question = buildQuestion({
      pair: rule.pair,
      feedId: rule.feedId,
      comparison: rule.comparison,
      thresholdUsd: threshold,
      targetSlot: Number(rule.targetSlot),
      maxSettlementSlot: Number(rule.maxSettlementSlot),
      maxAgeSlots: rule.maxAgeSlots,
      minFeedSamples: rule.minFeedSamples,
    });

    const baseUrl = `${req.nextUrl.origin}/api/actions/market/${id}`;
    const actions = rule.settled
      ? []
      : [
          { label: "Buy $5 YES (Protection)", href: `${baseUrl}?action=yes&amount=5` },
          { label: "Buy $5 NO (Underwrite)", href: `${baseUrl}?action=no&amount=5` },
          { label: "Settle & Earn 0.01 SOL", href: `${baseUrl}?action=settle` },
        ];

    return NextResponse.json(
      {
        type: "action",
        icon: `${req.nextUrl.origin}/favicon.ico`,
        title: `Proofline Verified: ${rule.pair} ${rule.comparison === "gte" ? ">=" : "<="} $${threshold}`,
        description: `${question} | Authority: Proofline PDA (${addresses.marketAuthority.toBase58().slice(0, 6)}…) | Status: ${rule.settled ? (rule.winningSide === 1 ? "Settled YES" : "Settled NO") : "Active"}`,
        label: rule.settled ? "Market Settled" : "Trade or Settle",
        disabled: rule.settled,
        links: { actions },
      },
      { headers: ACTION_HEADERS },
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Invalid market ID" },
      { status: 400, headers: ACTION_HEADERS },
    );
  }
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    const marketId = BigInt(id);
    const body = (await req.json()) as { account?: string };
    if (!body.account) {
      return NextResponse.json(
        { error: "Missing wallet account in request body" },
        { status: 400, headers: ACTION_HEADERS },
      );
    }

    const userPubkey = new PublicKey(body.account);
    const action = req.nextUrl.searchParams.get("action") || "yes";
    const amountUsdc = Number(req.nextUrl.searchParams.get("amount") || "5");
    const connection = new Connection(RPC_URL, "confirmed");
    const addresses = deriveProoflineMarketAddresses(marketId);

    const ruleInfo = await connection.getAccountInfo(addresses.rule, "confirmed");
    if (!ruleInfo) {
      return NextResponse.json(
        { error: "Market rule not found" },
        { status: 404, headers: ACTION_HEADERS },
      );
    }
    const rule = decodeResolutionRule(addresses.rule, Buffer.from(ruleInfo.data));

    const tx = new Transaction();
    let message = "";

    if (action === "settle") {
      const dummyWallet = {
        publicKey: userPubkey,
        async signTransaction<T>(t: T): Promise<T> {
          return t;
        },
      };
      const bundle = await buildSettlementInstructionBundle({
        connection,
        wallet: dummyWallet,
        creator: rule.creator,
        marketId,
        feedId: rule.feedId,
      });
      tx.add(...bundle.instructions);
      message = `Settle market #${id} via Switchboard & claim 0.01 SOL bounty.`;
    } else {
      const readonlyClient = createReadOnlyPredictClient(connection);
      const market = await readonlyClient.fetchMarket(addresses.market);
      if (!market) {
        return NextResponse.json(
          { error: "PREDICT market account not found" },
          { status: 404, headers: ACTION_HEADERS },
        );
      }
      const dir = action === "no" ? "usdcToNo" : "usdcToYes";
      const rawIn = Math.floor(amountUsdc * 1_000_000);
      const quote = quoteSwap(market, dir, rawIn);
      const minOut = minOutput(quote, 150);

      const provider = new AnchorProvider(
        connection,
        {
          publicKey: userPubkey,
          signTransaction: async <T,>(t: T) => t,
          signAllTransactions: async <T,>(t: T[]) => t,
        } as never,
        { commitment: "confirmed" },
      );
      const client = createPredictClient(provider);
      const swapIx = await client.ix.swap({
        signer: userPubkey,
        market: addresses.market,
        direction: dir,
        amountIn: rawIn,
        minOutput: minOut,
      });
      tx.add(swapIx);
      message = `Buy $${amountUsdc} ${action === "no" ? "NO" : "YES"} on Proofline Market #${id}.`;
    }

    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash;
    tx.feePayer = userPubkey;

    const serialized = tx
      .serialize({ requireAllSignatures: false, verifySignatures: false })
      .toString("base64");

    return NextResponse.json(
      { transaction: serialized, message },
      { headers: ACTION_HEADERS },
    );
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to build Blink transaction" },
      { status: 400, headers: ACTION_HEADERS },
    );
  }
}
