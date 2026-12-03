/**
 * Server side of "Clear dead tokens": reads the connected wallet's token accounts from a
 * Solana RPC node and their prices from CoinGecko, hands out a recent blockhash, and
 * simulates a transaction the page built. It never signs or sends anything: signing
 * happens in Phantom, in the visitor's browser.
 *
 * Privacy: the wallet arrives in a POST body, is used for these requests and dropped.
 * It is never logged or written anywhere, and the price requests skip the disk cache
 * (their URL lists the wallet's tokens).
 */
import type { CoinGecko } from "../../engine/src/coingecko.js";
import type { Receipt } from "../../engine/src/receipts.js";
import { TOKEN_PROGRAM, TOKEN_2022_PROGRAM, verifyMessage, MAX_TX_BYTES } from "../web/burn.js";

export const DEFAULT_RPC = "https://api.mainnet-beta.solana.com";
/** Token mints priced per CoinGecko request, and at most this many mints per wallet. */
const PRICE_BATCH = 30;
export const MAX_PRICED_MINTS = 300;

export interface TokenAccount {
  pubkey: string; mint: string; owner: string; program: string; amount: string; decimals: number;
  uiAmountString: string; lamports: number; state: string; isNative: boolean; closeAuthority: string | null;
}

export type RpcCall = (method: string, params: unknown[]) => Promise<any>;

export function rpcClient(url: string, fetchImpl: typeof fetch = fetch): RpcCall {
  let id = 0;
  return async (method, params) => {
    const r = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) });
    if (!r.ok) throw new RpcError(`RPC HTTP ${r.status}`);
    const j: any = await r.json();
    if (j.error) throw new RpcError(`RPC error ${j.error.code ?? ""}`.trim());
    return j.result;
  };
}
export class RpcError extends Error { override name = "RpcError"; }

/** Parse one entry of getTokenAccountsByOwner (jsonParsed). Null if it is not a plain token account. */
export function parseTokenAccount(entry: any, program: string): TokenAccount | null {
  const info = entry?.account?.data?.parsed?.info;
  const ta = info?.tokenAmount;
  if (typeof entry?.pubkey !== "string" || !info || !ta || entry?.account?.data?.parsed?.type !== "account") return null;
  return {
    pubkey: entry.pubkey, mint: String(info.mint), owner: String(info.owner), program,
    amount: String(ta.amount), decimals: Number(ta.decimals), uiAmountString: String(ta.uiAmountString ?? "0"),
    lamports: Number(entry.account.lamports ?? 0), state: String(info.state ?? "initialized"), isNative: !!info.isNative,
    closeAuthority: typeof info.closeAuthority === "string" ? info.closeAuthority : null,
  };
}

export async function tokenAccounts(rpc: RpcCall, owner: string): Promise<TokenAccount[]> {
  const out: TokenAccount[] = [];
  for (const program of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const r = await rpc("getTokenAccountsByOwner", [owner, { programId: program }, { encoding: "jsonParsed", commitment: "confirmed" }]);
    for (const e of r?.value ?? []) { const a = parseTokenAccount(e, program); if (a) out.push(a); }
  }
  return out;
}

/** USD prices for the mints that hold tokens. A mint CoinGecko does not price is left out (value unknown). */
export async function pricesFor(cg: CoinGecko, mints: string[]): Promise<{ prices: Record<string, number>; receipts: Receipt[]; notPriced: string[] }> {
  const uniq = [...new Set(mints)];
  const asked = uniq.slice(0, MAX_PRICED_MINTS);
  const prices: Record<string, number> = {};
  const receipts: Receipt[] = [];
  for (let i = 0; i < asked.length; i += PRICE_BATCH) {
    const r = await cg.tokenPrice(asked.slice(i, i + PRICE_BATCH));
    receipts.push(r.receipt);
    const tp = (r.data as any)?.data?.attributes?.token_prices ?? {};
    for (const [mint, v] of Object.entries(tp)) {
      const n = Number(v);
      if (v !== null && v !== "" && Number.isFinite(n) && n > 0) prices[mint] = n;
    }
  }
  return { prices, receipts, notPriced: uniq.slice(MAX_PRICED_MINTS) };
}

export async function latestBlockhash(rpc: RpcCall): Promise<{ blockhash: string; lastValidBlockHeight: number }> {
  const r = await rpc("getLatestBlockhash", [{ commitment: "confirmed" }]);
  return { blockhash: String(r.value.blockhash), lastValidBlockHeight: Number(r.value.lastValidBlockHeight) };
}

/**
 * Simulate a transaction built by the page, after checking it is only burn/close for the
 * owner's own accounts (so this endpoint cannot be used to simulate anything else).
 * Returns the owner's SOL before and after, the network fee, and any error with its logs.
 */
export async function simulate(rpc: RpcCall, owner: string, txBase64: string, accounts: { pubkey: string; mint: string; program: string; amount: string; decimals: number }[]) {
  const tx = Buffer.from(txBase64, "base64");
  if (tx.length < 66 || tx.length > MAX_TX_BYTES || tx[0] !== 1) throw new BadInput("not a single-signer transaction");
  const message = new Uint8Array(tx.subarray(65));
  try { verifyMessage(message, owner, accounts); } catch (e) { throw new BadInput(e instanceof Error ? e.message : "rejected"); }
  const [bal, sim, fee] = await Promise.all([
    rpc("getBalance", [owner, { commitment: "confirmed" }]),
    rpc("simulateTransaction", [txBase64, { encoding: "base64", sigVerify: false, replaceRecentBlockhash: false, commitment: "confirmed", accounts: { encoding: "base64", addresses: [owner] } }]),
    rpc("getFeeForMessage", [Buffer.from(message).toString("base64"), { commitment: "confirmed" }]).catch(() => null),
  ]);
  const v = sim?.value ?? {};
  const after = v.accounts?.[0]?.lamports;
  return {
    ok: v.err === null || v.err === undefined,
    err: v.err ?? null,
    logs: Array.isArray(v.logs) ? v.logs.slice(-12) : [],
    unitsConsumed: v.unitsConsumed ?? null,
    lamportsBefore: Number(bal?.value ?? NaN),
    lamportsAfter: typeof after === "number" ? after : null,
    feeLamports: typeof fee?.value === "number" ? fee.value : null,
    simulatedAt: new Date().toISOString(),
  };
}
export class BadInput extends Error { override name = "BadInput"; }
