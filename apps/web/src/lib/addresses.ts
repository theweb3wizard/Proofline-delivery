import { Buffer } from "buffer";
import {
  PublicKey,
} from "@solana/web3.js";

const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const TOKEN_METADATA_PROGRAM_ID = new PublicKey("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");

function readProgramId(name: string): PublicKey {
  const raw = name === "PREDICT"
    ? process.env.NEXT_PUBLIC_PREDICT_PROGRAM_ID
    : process.env.NEXT_PUBLIC_PROOFLINE_PROGRAM_ID;
  if (!raw) throw new Error(`${name} program ID is not configured.`);
  return new PublicKey(raw);
}

export function encodeU64LE(value: bigint | number): Buffer {
  const n = BigInt(value);
  if (n < 0n || n > (2n ** 64n - 1n)) throw new RangeError("Value is outside u64 range.");
  const bytes = Buffer.alloc(8);
  new DataView(bytes.buffer, bytes.byteOffset, 8).setBigUint64(0, n, true);
  return bytes;
}

export function deriveProoflineMarketAddresses(marketId: bigint | number) {
  const prooflineProgramId = readProgramId("PROOFLINE");
  const predictProgramId = readProgramId("PREDICT");
  const marketIdBytes = encodeU64LE(marketId);

  const [marketAuthority] = PublicKey.findProgramAddressSync(
    [Buffer.from("market-authority"), marketIdBytes],
    prooflineProgramId,
  );
  const [market] = PublicKey.findProgramAddressSync(
    [Buffer.from("market"), marketIdBytes],
    predictProgramId,
  );
  const [yesMint] = PublicKey.findProgramAddressSync(
    [Buffer.from("yes_mint"), market.toBuffer()],
    predictProgramId,
  );
  const [noMint] = PublicKey.findProgramAddressSync(
    [Buffer.from("no_mint"), market.toBuffer()],
    predictProgramId,
  );
  const [marketVault] = PublicKey.findProgramAddressSync(
    [Buffer.from("vault"), market.toBuffer()],
    predictProgramId,
  );
  const [yesMetadata] = PublicKey.findProgramAddressSync(
    [Buffer.from("metadata"), TOKEN_METADATA_PROGRAM_ID.toBuffer(), yesMint.toBuffer()],
    TOKEN_METADATA_PROGRAM_ID,
  );
  const [noMetadata] = PublicKey.findProgramAddressSync(
    [Buffer.from("metadata"), TOKEN_METADATA_PROGRAM_ID.toBuffer(), noMint.toBuffer()],
    TOKEN_METADATA_PROGRAM_ID,
  );
  const [rule] = PublicKey.findProgramAddressSync(
    [Buffer.from("rule"), market.toBuffer()],
    prooflineProgramId,
  );

  const collateralMintRaw = process.env.NEXT_PUBLIC_PREDICT_COLLATERAL_MINT;
  if (!collateralMintRaw) throw new Error("PREDICT collateral mint is not configured.");

  return {
    prooflineProgramId,
    predictProgramId,
    marketAuthority,
    market,
    yesMint,
    noMint,
    marketVault,
    yesMetadata,
    noMetadata,
    rule,
    collateralMint: new PublicKey(collateralMintRaw),
    tokenMetadataProgram: TOKEN_METADATA_PROGRAM_ID,
    tokenProgram: TOKEN_PROGRAM_ID,
  };
}
