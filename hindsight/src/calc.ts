/**
 * The pure calculations behind Wallet Hindsight. Nothing here fetches data:
 * every function takes parsed CoinGecko responses and returns plain numbers,
 * so each figure can be recomputed by hand from its receipts.
 */
import { addDays } from "../../engine/src/dates.js";
import { valueOnOrBefore, type DailySeries } from "../../engine/src/series.js";

// ---------------------------------------------------------------------------
// Profit and loss (from /onchain/wallets/{address}/pnl)

export interface TokenStat {
  address: string;
  name: string | null;
  symbol: string | null;
  realizedUsd: number;
  unrealizedUsd: number | null;
  avgBuyPriceUsd: number | null;
  avgSellPriceUsd: number | null;
  buyCount: number;
  sellCount: number;
  buyTokens: number;
  sellTokens: number;
  buyUsd: number;
  sellUsd: number;
}

const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export function parseTokenStat(raw: any): TokenStat | null {
  if (!raw || typeof raw.address !== "string") return null;
  return {
    address: raw.address,
    name: raw.name ?? null,
    symbol: raw.symbol ?? null,
    realizedUsd: num(raw.realized_pnl_usd) ?? 0,
    unrealizedUsd: num(raw.unrealized_pnl_usd),
    avgBuyPriceUsd: num(raw.average_buy_price_usd),
    avgSellPriceUsd: num(raw.average_sell_price_usd),
    buyCount: num(raw.total_buy_count) ?? 0,
    sellCount: num(raw.total_sell_count) ?? 0,
    buyTokens: num(raw.total_buy_token_amount) ?? 0,
    sellTokens: num(raw.total_sell_token_amount) ?? 0,
    buyUsd: num(raw.total_buy_usd) ?? 0,
    sellUsd: num(raw.total_sell_usd) ?? 0,
  };
}

/** SOL, wrapped or staked SOL, and stablecoins: what a wallet trades *with*, not meme tokens. */
export const NOT_MEME_MINTS = new Set([
  "So11111111111111111111111111111111111111112", // wrapped SOL
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", // USDC
  "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", // USDT
  "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYLCU6eVYH6Gy2T", // PYUSD
  "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So", // mSOL
  "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn", // JitoSOL
  "bSo13r4TkiE4KumL71LsHTPpL2euBYLFx6h9HP3piy1", // bSOL
  "jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v", // JupSOL
  "5oVNBeEEQvYi1cX3ir8Dx5n1P7pdxydbGF2X4TxVusJm", // INF
]);
export const NOT_MEME_SYMBOLS = /^(w?sol|msol|jitosol|bsol|jupsol|stsol|inf|usdc|usdt|pyusd|usds|usd1|usdg|fdusd|dai|usdh|uxd|eurc)$/i;

export function isMemeCandidate(t: Pick<TokenStat, "address" | "symbol">): boolean {
  return !NOT_MEME_MINTS.has(t.address) && !NOT_MEME_SYMBOLS.test((t.symbol ?? "").replace(/^\$/, "").trim());
}

export interface Headline {
  tokensTraded: number;
  inProfit: number;
  inLoss: number;
  realizedUsd: number;
  unrealizedUsd: number;
  totalUsd: number;
  putInUsd: number;
  takenOutUsd: number;
  excluded: { symbol: string | null; address: string }[];
}

/** Totals over meme tokens only (SOL and stablecoins left out and listed). */
export function headline(stats: TokenStat[]): Headline {
  const memes = stats.filter(isMemeCandidate);
  const sum = (f: (t: TokenStat) => number) => memes.reduce((a, t) => a + f(t), 0);
  const result = (t: TokenStat) => t.realizedUsd + (t.unrealizedUsd ?? 0);
  const realizedUsd = sum((t) => t.realizedUsd);
  const unrealizedUsd = sum((t) => t.unrealizedUsd ?? 0);
  return {
    tokensTraded: memes.length,
    inProfit: memes.filter((t) => result(t) > 0).length,
    inLoss: memes.filter((t) => result(t) < 0).length,
    realizedUsd,
    unrealizedUsd,
    totalUsd: realizedUsd + unrealizedUsd,
    putInUsd: sum((t) => t.buyUsd),
    takenOutUsd: sum((t) => t.sellUsd),
    excluded: stats.filter((t) => !isMemeCandidate(t)).map((t) => ({ symbol: t.symbol, address: t.address })),
  };
}

/** The positions studied in detail: the most money put in (bought with USD value, not airdrops). */
export function pickPositions(stats: TokenStat[], n = 10): TokenStat[] {
  return stats
    .filter((t) => isMemeCandidate(t) && t.buyCount > 0 && t.buyUsd > 0)
    .sort((a, b) => b.buyUsd - a.buyUsd)
    .slice(0, n);
}

// ---------------------------------------------------------------------------
// Trades (from /onchain/networks/solana/wallets/{address}/trades?token=...)

export interface Trade {
  id: string;
  time: string;
  day: string;
  side: "buy" | "sell";
  tokenAmount: number;
  usd: number;
  anomalous: boolean;
  tx: string;
  /** The pool the trade went through. */
  pool: string | null;
  receiptId: string;
}

/** One trade of `token`: a buy when the wallet received it, a sell when it gave it up. */
export function parseTrade(raw: any, token: string, receiptId: string): Trade | null {
  const a = raw?.attributes;
  if (!a || typeof a.block_timestamp !== "string") return null;
  let side: Trade["side"];
  let amount: number | null;
  if (a.to_token_address === token) { side = "buy"; amount = num(a.to_token_amount); }
  else if (a.from_token_address === token) { side = "sell"; amount = num(a.from_token_amount); }
  else return null;
  const usd = num(a.volume_in_usd);
  if (amount === null || amount <= 0 || usd === null || usd < 0) return null;
  return { id: String(raw.id ?? a.tx_hash), time: a.block_timestamp, day: a.block_timestamp.slice(0, 10), side, tokenAmount: amount, usd, anomalous: a.is_anomalous === true, tx: String(a.tx_hash ?? ""), pool: typeof a.pool_address === "string" ? a.pool_address : null, receiptId };
}

// ---------------------------------------------------------------------------
// The same money in SOL

export interface SolComparison {
  /** USD spent on the buys that were counted. */
  spentUsd: number;
  /** USD received from sells of tokens that were bought (the matched part). */
  proceedsUsd: number;
  /** Tokens bought and not sold, valued at today's price. */
  heldTokens: number;
  heldValueUsd: number | null;
  /** proceeds + held value: what the trades came to. */
  yoursUsd: number | null;
  /** The SOL alternative: SOL sold on the same days in the same proportion, plus SOL still held at today's price. */
  solProceedsUsd: number;
  solHeldUsd: number;
  solUsd: number;
  counted: { buys: number; sells: number };
  skipped: { anomalous: number; noSolPrice: number; soldMoreThanBought: number };
  /** Tokens sold that this wallet's counted buys do not explain (received by transfer, or buys not found). */
  unmatchedSellTokens: number;
}

/**
 * Like-for-like: each buy's USD buys SOL on the same day at that day's SOL price.
 * Each sell of a fraction f of the tokens held sells the same fraction f of the SOL
 * held, on the same day. Whatever is left on both sides is valued today.
 * Sells beyond the tokens bought (received by transfer) count only for the part
 * covered by buys, on both sides.
 */
export function compareWithSol(trades: Trade[], sol: DailySeries, opts: { solNow: number; tokenNow: number | null; maxGapDays?: number }): SolComparison {
  const gap = opts.maxGapDays ?? 3;
  const sorted = [...trades].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : a.side === "buy" ? -1 : 1));
  let held = 0, solStack = 0, spent = 0, proceeds = 0, solProceeds = 0, unmatched = 0;
  const counted = { buys: 0, sells: 0 };
  const skipped = { anomalous: 0, noSolPrice: 0, soldMoreThanBought: 0 };
  for (const t of sorted) {
    if (t.anomalous) { skipped.anomalous++; continue; }
    const solPrice = valueOnOrBefore(sol, t.day, gap)?.value;
    if (!solPrice) { skipped.noSolPrice++; continue; }
    if (t.side === "buy") {
      held += t.tokenAmount; spent += t.usd; solStack += t.usd / solPrice; counted.buys++;
      continue;
    }
    if (held <= 0) { unmatched += t.tokenAmount; skipped.soldMoreThanBought++; continue; }
    const covered = Math.min(t.tokenAmount, held);
    const frac = covered / held;
    proceeds += t.usd * (covered / t.tokenAmount);
    const solSold = solStack * frac;
    solProceeds += solSold * solPrice;
    solStack -= solSold;
    held -= covered;
    unmatched += t.tokenAmount - covered;
    if (held < 1e-9 * covered) { held = 0; solStack = 0; }
    counted.sells++;
  }
  const heldValue = held === 0 ? 0 : opts.tokenNow === null ? null : held * opts.tokenNow;
  const solHeld = solStack * opts.solNow;
  return {
    spentUsd: spent, proceedsUsd: proceeds, heldTokens: held, heldValueUsd: heldValue,
    yoursUsd: heldValue === null ? null : proceeds + heldValue,
    solProceedsUsd: solProceeds, solHeldUsd: solHeld, solUsd: solProceeds + solHeld,
    counted, skipped, unmatchedSellTokens: unmatched,
  };
}

// ---------------------------------------------------------------------------
// Timing: the highest daily price after the first buy

export interface Timing {
  firstBuyDay: string;
  peak: { day: string; priceUsd: number } | null;
  nowPriceUsd: number | null;
  nowDay: string | null;
  /** Average sell price / later peak (0.4 = sold at 40% of the peak). */
  sellShareOfPeak: number | null;
  /** Average buy price / later peak. */
  buyShareOfPeak: number | null;
  /** Price now / peak - 1 (-0.9 = 90% below the peak). */
  nowFromPeak: number | null;
}

export function timing(price: DailySeries, firstBuyDay: string, avgSell: number | null, avgBuy: number | null): Timing {
  let peak: Timing["peak"] = null;
  let last: [string, number] | null = null;
  for (const [day, v] of price) {
    if (day < firstBuyDay) continue;
    if (!peak || v > peak.priceUsd) peak = { day, priceUsd: v };
    last = [day, v];
  }
  const share = (x: number | null) => (x !== null && x > 0 && peak ? x / peak.priceUsd : null);
  return {
    firstBuyDay, peak,
    nowPriceUsd: last ? last[1] : null, nowDay: last ? last[0] : null,
    sellShareOfPeak: share(avgSell), buyShareOfPeak: share(avgBuy),
    nowFromPeak: last && peak ? last[1] / peak.priceUsd - 1 : null,
  };
}

/** Plain-words verdict on timing. */
export function timingText(t: Timing, sold: boolean, stillHeld: boolean): string {
  const p = (x: number) => (x > 0.99 && x < 1 ? "over 99%" : `${Math.round(x * 100)}%`);
  const parts: string[] = [];
  if (sold && t.sellShareOfPeak !== null) {
    parts.push(t.sellShareOfPeak >= 1 ? `Sold on average at or above the highest daily price after the first buy (${p(t.sellShareOfPeak)} of it)` : `Sold on average at ${p(t.sellShareOfPeak)} of the later peak`);
  }
  if (t.nowFromPeak !== null) {
    if (stillHeld && t.nowFromPeak <= -0.5) parts.push(`held some through a fall of ${p(-t.nowFromPeak)} from that peak`);
    else if (t.nowFromPeak <= -0.5) parts.push(`the price is now ${p(-t.nowFromPeak)} below that peak`);
    else if (t.nowFromPeak < 0) parts.push(`the price is now ${p(-t.nowFromPeak)} below that peak`);
  }
  if (!parts.length) return "—";
  const s = parts.join("; ");
  return s.charAt(0).toUpperCase() + s.slice(1) + ".";
}

/** Keep the days up to and including `day` (to measure signs as they stood then). */
export function upTo(series: DailySeries, day: string): DailySeries {
  return new Map([...series].filter(([d]) => d <= day));
}

export const dayBefore = (day: string) => addDays(day, -1);

// ---------------------------------------------------------------------------
// Formatting for the shareable summary

export function usd(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "—";
  const s = v < 0 ? "-" : "";
  const a = Math.abs(v);
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e4) return `${s}$${Math.round(a / 1e3)}K`;
  if (a >= 1e3) return `${s}$${(a / 1e3).toFixed(1)}K`;
  return `${s}$${a.toFixed(a >= 1 ? 0 : 2)}`;
}
export const signedUsd = (v: number | null) => (v === null ? "—" : (v > 0 ? "+" : "") + usd(v));

// ---------------------------------------------------------------------------
// Ranges for anything shared: never an exact amount.

const BANDS = [0, 1e3, 2e3, 5e3, 1e4, 2e4, 5e4, 1e5, 2e5, 5e5, 1e6, 2e6, 5e6, 1e7, 2e7, 5e7, 1e8, 2e8, 5e8, 1e9, 2e9, 5e9, 1e10];
const short = (v: number) => (v >= 1e9 ? `$${v / 1e9}B` : v >= 1e6 ? `$${v / 1e6}M` : v >= 1e3 ? `$${v / 1e3}K` : `$${v}`);

/** "a gain of $2M–$5M", "a loss of $10K–$20K", "less than $1K either way". */
export function usdRange(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  if (a < 1e3) return "less than $1K either way";
  let lo = BANDS[BANDS.length - 1]!, hi: number | null = null;
  for (let i = 1; i < BANDS.length; i++) if (a < BANDS[i]!) { lo = BANDS[i - 1]!; hi = BANDS[i]!; break; }
  const band = hi === null ? `over ${short(lo)}` : `${short(lo)}–${short(hi)}`;
  return `${v > 0 ? "a gain" : "a loss"} of ${band}`;
}
