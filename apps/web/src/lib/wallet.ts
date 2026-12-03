import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  VersionedTransaction,
} from "@solana/web3.js";

export type WalletKind = "phantom" | "solflare" | "burner-primary" | "burner-settler";

export interface ConnectedWallet {
  kind: WalletKind;
  label: string;
  publicKey: PublicKey;
  signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T>;
  signAllTransactions<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]>;
}

interface BrowserProvider {
  isPhantom?: boolean;
  isSolflare?: boolean;
  publicKey?: { toBytes(): Uint8Array; toString(): string };
  connect(): Promise<{ publicKey?: { toBytes(): Uint8Array; toString(): string } }>;
  disconnect?(): Promise<void>;
  signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T>;
  signAllTransactions?<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]>;
}

const BURNER_PRIMARY_KEY = "proofline_devnet_burner_primary_v1";
const BURNER_SETTLER_KEY = "proofline_devnet_burner_settler_v1";
const PREDICT_FAUCET_URL = "https://pm-amm-devnet.vercel.app/api/faucet";

export function getOrCreateBurnerKeypair(slot: "primary" | "settler"): Keypair {
  if (typeof window === "undefined") {
    throw new Error("Burner wallet is only available in the browser.");
  }
  const storageKey = slot === "primary" ? BURNER_PRIMARY_KEY : BURNER_SETTLER_KEY;
  const saved = window.localStorage.getItem(storageKey);
  if (saved) {
    try {
      const secret = Uint8Array.from(JSON.parse(saved) as number[]);
      return Keypair.fromSecretKey(secret);
    } catch {
      window.localStorage.removeItem(storageKey);
    }
  }
  const kp = Keypair.generate();
  window.localStorage.setItem(storageKey, JSON.stringify(Array.from(kp.secretKey)));
  return kp;
}

export function createBurnerWalletAdapter(slot: "primary" | "settler"): ConnectedWallet {
  const keypair = getOrCreateBurnerKeypair(slot);
  return {
    kind: slot === "primary" ? "burner-primary" : "burner-settler",
    label: slot === "primary" ? "Burner A (Creator/Trader)" : "Burner B (Settler)",
    publicKey: keypair.publicKey,
    async signTransaction<T extends Transaction | VersionedTransaction>(tx: T): Promise<T> {
      if (tx instanceof Transaction) {
        tx.partialSign(keypair);
      } else {
        tx.sign([keypair]);
      }
      return tx;
    },
    async signAllTransactions<T extends Transaction | VersionedTransaction>(txs: T[]): Promise<T[]> {
      for (const tx of txs) {
        if (tx instanceof Transaction) {
          tx.partialSign(keypair);
        } else {
          tx.sign([keypair]);
        }
      }
      return txs;
    },
  };
}

export async function connectBrowserWallet(kind: "phantom" | "solflare"): Promise<ConnectedWallet> {
  const win = window as unknown as {
    phantom?: { solana?: BrowserProvider };
    solana?: BrowserProvider;
    solflare?: BrowserProvider;
  };
  const provider =
    kind === "phantom"
      ? win.phantom?.solana ?? (win.solana?.isPhantom ? win.solana : undefined)
      : win.solflare;

  if (!provider) {
    throw new Error(
      kind === "phantom"
        ? "Phantom wallet extension not detected. Use the 1-Tap Devnet Burner or install Phantom."
        : "Solflare wallet extension not detected. Use the 1-Tap Devnet Burner or install Solflare.",
    );
  }

  const res = await provider.connect();
  const pkRaw = res?.publicKey ?? provider.publicKey;
  if (!pkRaw) throw new Error("Wallet connected without a public key.");
  const publicKey = new PublicKey(pkRaw.toString());

  return {
    kind,
    label: kind === "phantom" ? "Phantom" : "Solflare",
    publicKey,
    signTransaction: (tx) => provider.signTransaction(tx),
    signAllTransactions: async (txs) => {
      if (provider.signAllTransactions) return provider.signAllTransactions(txs);
      const signed = [];
      for (const tx of txs) signed.push(await provider.signTransaction(tx));
      return signed;
    },
  };
}

export async function requestDevnetFaucet(wallet: PublicKey): Promise<{ ok: boolean; message: string }> {
  const res = await fetch(PREDICT_FAUCET_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ wallet: wallet.toBase58() }),
  });
  const body = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    amount?: number;
    sol?: number;
    error?: string;
    signature?: string;
  };
  if (!res.ok) {
    return {
      ok: false,
      message: body.error || `Faucet returned ${res.status}. Try again later or use solana airdrop.`,
    };
  }
  return {
    ok: true,
    message: `Funded ${body.amount ?? 1000} mUSDC${body.sol ? ` + ${body.sol} SOL` : ""} (${body.signature?.slice(0, 8) ?? "confirmed"}…).`,
  };
}

export async function sendAndConfirmWalletTransaction(
  connection: Connection,
  wallet: ConnectedWallet,
  tx: Transaction,
): Promise<string> {
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer = wallet.publicKey;
  const signed = await wallet.signTransaction(tx);
  const sig = await connection.sendRawTransaction(signed.serialize(), {
    skipPreflight: false,
    preflightCommitment: "confirmed",
  });
  await connection.confirmTransaction(
    { signature: sig, blockhash, lastValidBlockHeight },
    "confirmed",
  );
  return sig;
}
