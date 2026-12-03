/**
 * One analysis of one Solana wallet: profit and loss on meme tokens, the same
 * money in SOL on the same days, timing against the later peak, and AVOID.NET's
 * records. Every figure points at the receipts of the responses it came from.
 */
import type { CoinGecko } from "../../engine/src/coingecko.js";
import type { AvoidClient } from "../../engine/src/avoid.js";
import { HttpError } from "../../engine/src/http.js";
import type { Receipt, Sourced } from "../../engine/src/receipts.js";
import { fromMarketChart, fromOhlcv, valueOnOrBefore, firstDay, lastDay, type DailySeries } from "../../engine/src/series.js";
import { addDays, dayOf } from "../../engine/src/dates.js";
import { evaluateSignals, type Thresholds } from "./signals.js";
import {
  compareWithSol, dayBefore, headline, parseTokenStat, parseTrade, pickPositions, signedUsd, timing, timingText, upTo, usd,
  type Headline, type SolComparison, type Timing, type TokenStat, type Trade,
} from "./calc.js";

export const LIMITS = {
  /** PnL pages of 300 tokens each. Wallet-wide totals come from page 1 regardless. */
  pnlPages: 5,
  /** Positions studied in detail. */
  positions: 10,
  /** 30-day windows of trades read per token (CoinGecko allows at most 30 days per request). */
  windowsPerToken: 18,
  /** Stop early when this many windows in a row from the start held no trades at all. */
  emptyWindowsToGiveUp: 6,
  /** Extra windows read before the token's first daily price, when buys are still missing. */
  windowsBefore: 2,
  /** Pages of 300 trades per window. */
  pagesPerWindow: 3,
  /** Trade requests per analysis, across all tokens. */
  tradeCalls: 120,
  /** Tokens worked on at the same time. */
  concurrency: 3,
} as const;

const WINDOW_SECONDS = 30 * 86_400;
export const SENTINEL_BRIEF = "https://avoid-sentinel-production.up.railway.app/#/?mint=";
export const HINDSIGHT_URL = "https://wallet-hindsight-production.up.railway.app/#/?wallet=";

export interface Position {
  mint: string;
  symbol: string | null;
  name: string | null;
  pnl: TokenStat;
  pnlReceipt: string;
  priceSource: "coingecko_market_chart" | "onchain_ohlcv" | null;
  priceReceipts: string[];
  trades: {
    expected: { buys: number; sells: number };
    found: { buys: number; sells: number };
    complete: boolean;
    windowsRead: number;
    firstBuyDay: string | null;
    lastTradeDay: string | null;
    receipts: string[];
    startDay: string;
    stoppedBy: "complete" | "reached_today" | "window_cap" | "call_budget" | "page_cap" | "no_prices" | "none_found";
  };
  sol: SolComparison | null;
  timing: Timing | null;
  timingText: string;
  avoid: { slug: string; url: string; trustScore: number | null; receipt: string } | null;
  signals: { measuredOn: string; results: { key: string; label: string; value: number | null; fired: boolean; threshold: number | null; direction: string | null; hitRate: number | null; falseAlarmRate: number | null; note?: string }[]; receipts: string[] } | null;
  sentinelUrl: string;
  notes: string[];
}

export interface Analysis {
  wallet: string;
  asOf: string;
  empty: boolean;
  headline: Headline & {
    walletWide: { realizedUsd: number | null; unrealizedUsd: number | null; totalTokens: number | null };
    pagesRead: number;
    tokensRead: number;
    partial: boolean;
    receipts: string[];
  };
  solNow: { priceUsd: number; day: string; receipt: string } | null;
  totals: {
    positionsCompared: number;
    spentUsd: number;
    yoursUsd: number;
    solUsd: number;
    positionsAheadOfSol: number;
  } | null;
  positions: Position[];
  summaryText: string;
  cost: { coingeckoCalls: number; coingeckoFromCache: number; tradeCalls: number };
  limits: typeof LIMITS;
  receipts: Receipt[];
}

export interface AnalyzeDeps {
  /** Token and SOL data (may be disk-cached). */
  cg: CoinGecko;
  /** Wallet data (never disk-cached). */
  cgWallet: CoinGecko;
  avoid: AvoidClient;
  thresholds: Thresholds | null;
  now?: () => number;
  onProgress?: (text: string) => void;
  avoidSiteUrl?: string;
}

async function soft<T>(p: Promise<Sourced<T>>): Promise<Sourced<T> | null> {
  try { return await p; } catch (e) { if (e instanceof HttpError && (e.status === 400 || e.status === 404)) return null; throw e; }
}

export async function analyzeWallet(wallet: string, deps: AnalyzeDeps): Promise<Analysis> {
  const now = deps.now ?? Date.now;
  const today = dayOf(now());
  const progress = deps.onProgress ?? (() => {});
  const receipts = new Map<string, Receipt>();
  const cost = { coingeckoCalls: 0, coingeckoFromCache: 0, tradeCalls: 0 };
  const keep = <T>(s: Sourced<T> | null): Sourced<T> | null => {
    if (!s) return s;
    receipts.set(s.receipt.id, s.receipt);
    if (s.receipt.source === "coingecko") { if (s.receipt.fromCache) cost.coingeckoFromCache++; else cost.coingeckoCalls++; }
    return s;
  };

  // 1. Profit and loss, all pages up to the cap.
  const stats: TokenStat[] = [];
  const statReceipt = new Map<string, string>();
  const pnlReceipts: string[] = [];
  let walletWide: Analysis["headline"]["walletWide"] = { realizedUsd: null, unrealizedUsd: null, totalTokens: null };
  let pagesRead = 0;
  for (let page = 1; page <= LIMITS.pnlPages; page++) {
    progress(`Reading profit and loss${page > 1 ? ` (page ${page})` : ""}…`);
    const r = keep(await soft(deps.cgWallet.walletPnl(wallet, { page, perPage: 300 })));
    if (!r) break;
    pagesRead++;
    pnlReceipts.push(r.receipt.id);
    const a: any = (r.data as any)?.data?.attributes ?? {};
    if (page === 1) walletWide = { realizedUsd: numOrNull(a.total_realized_pnl_usd), unrealizedUsd: numOrNull(a.total_unrealized_pnl_usd), totalTokens: numOrNull(a.total_tokens) };
    const rows: any[] = a.token_stats ?? [];
    for (const raw of rows) {
      const t = parseTokenStat(raw);
      if (t && !statReceipt.has(t.address)) { stats.push(t); statReceipt.set(t.address, r.receipt.id); }
    }
    if (rows.length < 300) break;
  }
  const head = headline(stats);
  const tokensRead = stats.length;
  const partial = walletWide.totalTokens !== null && tokensRead < walletWide.totalTokens;

  // 3. The biggest positions in detail.
  const picked = pickPositions(stats, LIMITS.positions);

  // 2. SOL's daily price history (one request, shared by every position).
  const solChart = picked.length ? (progress("Reading SOL's daily prices…"), keep(await soft(deps.cg.coinMarketChart("solana", "max")))) : null;
  const solSeries: DailySeries = solChart ? fromMarketChart((solChart.data as any).prices) : new Map();
  const solLast = lastDay(solSeries);
  const solNow = solChart && solLast ? { priceUsd: solSeries.get(solLast)!, day: solLast, receipt: solChart.receipt.id } : null;

  const positions: Position[] = [];
  let finished = 0;
  const status = new Map<string, string>();
  const tell = () => progress(`Reading prices and trades for your ${picked.length} biggest positions (${finished} done)… ${[...status.values()].join(" · ")}`);
  const work = async (stat: TokenStat, startOverride?: string) => {
    const label = stat.symbol ?? stat.address.slice(0, 6);
    status.set(stat.address, `${label}: prices`); tell();
    const pos: Position = {
      mint: stat.address, symbol: stat.symbol, name: stat.name, pnl: stat, pnlReceipt: statReceipt.get(stat.address)!,
      priceSource: null, priceReceipts: [],
      trades: { expected: { buys: stat.buyCount, sells: stat.sellCount }, found: { buys: 0, sells: 0 }, complete: false, windowsRead: 0, firstBuyDay: null, lastTradeDay: null, receipts: [], startDay: today, stoppedBy: "no_prices" },
      sol: null, timing: null, timingText: "—", avoid: null, signals: null,
      sentinelUrl: SENTINEL_BRIEF + stat.address, notes: [],
    };
    positions[picked.indexOf(stat)] = pos;

    // Daily prices: CoinGecko's listed-coin history when listed, otherwise on-chain daily candles.
    let price: DailySeries = new Map();
    let volume: DailySeries | null = null;
    const info = keep(await soft(deps.cg.tokenInfo(stat.address)));
    const coinId: string | null = (info?.data as any)?.data?.attributes?.coingecko_coin_id ?? null;
    if (coinId) {
      const mc = keep(await soft(deps.cg.coinMarketChart(coinId, "max")));
      if (mc) {
        price = fromMarketChart((mc.data as any).prices);
        volume = fromMarketChart((mc.data as any).total_volumes);
        pos.priceSource = "coingecko_market_chart";
        pos.priceReceipts.push(mc.receipt.id);
      }
    }
    if (!price.size) {
      const oh = keep(await soft(deps.cg.tokenOhlcv(stat.address, "day", { limit: 1000 })));
      const list: number[][] = (oh?.data as any)?.data?.attributes?.ohlcv_list ?? [];
      if (oh && list.length) {
        price = fromOhlcv(list);
        volume = new Map(list.map((r) => [dayOf(r[0]! * 1000), r[5]!] as [string, number]));
        pos.priceSource = "onchain_ohlcv";
        pos.priceReceipts.push(oh.receipt.id);
      }
    }
    if (!price.size) { pos.notes.push("CoinGecko has no daily prices for this token, so its trades were not compared."); return; }

    // Trades, 30 days at a time from just before the first daily price (a token can trade
    // before CoinGecko lists it), until every buy and sell the PnL counts is found.
    const startDay = startOverride && startOverride > firstDay(price)! ? startOverride : addDays(firstDay(price)!, -3);
    const trades = await readTrades(deps.cgWallet, wallet, stat, startDay, today, cost, keep, (w) => { status.set(stat.address, `${label}: trades, month ${w}`); tell(); });
    pos.trades = { ...pos.trades, ...trades.summary };
    const buys = trades.list.filter((t) => t.side === "buy");
    pos.trades.firstBuyDay = buys[0]?.day ?? null;
    pos.trades.lastTradeDay = trades.list.at(-1)?.day ?? null;
    if (pos.trades.found.buys + pos.trades.found.sells === 0) pos.notes.push(`CoinGecko returned none of this token's ${stat.buyCount} buys and ${stat.sellCount} sells (${stopReason(pos.trades.stoppedBy)}), so it was not compared.`);
    else if (!pos.trades.complete) pos.notes.push(`Found ${pos.trades.found.buys} of ${stat.buyCount} buys and ${pos.trades.found.sells} of ${stat.sellCount} sells (${stopReason(pos.trades.stoppedBy)}); the SOL comparison uses the trades found.`);

    const tokenNow = valueOnOrBefore(price, today, 2)?.value ?? null;
    if (solNow && buys.length) {
      pos.sol = compareWithSol(trades.list, solSeries, { solNow: solNow.priceUsd, tokenNow });
      if (pos.sol.skipped.anomalous) pos.notes.push(`${pos.sol.skipped.anomalous} trade(s) CoinGecko marks as anomalous were left out of the comparison.`);
      if (pos.sol.unmatchedSellTokens > 0) pos.notes.push(pos.trades.complete
        ? "This wallet sold more of the token than its trades bought (the rest arrived by transfer); only the part of each sale covered by its own buys is compared."
        : "Some tokens sold were not bought in the trades found; only the part of each sale covered by buys found is compared.");
    }
    if (pos.trades.firstBuyDay) {
      pos.timing = timing(price, pos.trades.firstBuyDay, stat.sellCount > 0 ? stat.avgSellPriceUsd : null, stat.avgBuyPriceUsd);
      // Still held means CoinGecko reports a current balance (unrealized profit or loss).
      const stillHeld = stat.unrealizedUsd !== null && stat.unrealizedUsd !== 0;
      pos.timingText = timingText(pos.timing, stat.sellCount > 0, stillHeld);

      // Stretch: Sentinel's measured warning signs, as they stood the day before the first buy.
      const asOf = dayBefore(pos.trades.firstBuyDay);
      const priceThen = upTo(price, asOf);
      if (priceThen.size >= 3) {
        const res = evaluateSignals({ price: priceThen, volume: volume ? upTo(volume, asOf) : null, sol: upTo(solSeries, asOf), holders: null, today: asOf }, deps.thresholds)
          .filter((s) => s.key !== "holders_14d");
        pos.signals = {
          measuredOn: asOf,
          results: res.map((s) => ({ key: s.key, label: s.label, value: s.value, fired: s.fired, threshold: s.threshold?.threshold ?? null, direction: s.threshold?.direction ?? null, hitRate: s.threshold?.hitRate ?? null, falseAlarmRate: s.threshold?.falseAlarmRate ?? null, note: s.note })),
          receipts: [...pos.priceReceipts, ...(solChart ? [solChart.receipt.id] : [])],
        };
      }
    }
  };
  const queue = [...picked];
  await Promise.all(Array.from({ length: Math.min(LIMITS.concurrency, queue.length) }, async () => {
    for (let stat = queue.shift(); stat; stat = queue.shift()) {
      try { await work(stat); }
      catch (err) {
        const pos = positions[picked.indexOf(stat)];
        if (!pos || !(err instanceof HttpError)) throw err;
        pos.notes.push(`CoinGecko answered ${err.status} while reading this token, so it is only partly analysed.`);
      }
      status.delete(stat.address); finished++; tell();
    }
  }));

  // Second pass: an older token (listed long before this wallet traded it) can run out of
  // months before reaching the wallet's trades. Start those again from the earliest trade
  // found for any other position, less two months.
  const earliest = positions.map((p) => p?.trades.firstBuyDay).filter((d): d is string => !!d).sort()[0];
  if (earliest) {
    const restart = addDays(earliest, -60);
    for (const stat of picked) {
      const pos = positions[picked.indexOf(stat)];
      if (!pos || pos.trades.stoppedBy !== "none_found" || pos.trades.startDay >= restart) continue;
      status.set(stat.address, `${stat.symbol ?? stat.address.slice(0, 6)}: second look`); tell();
      const before = pos.trades;
      try {
        await work(stat, restart);
        const now = positions[picked.indexOf(stat)]!;
        now.trades.windowsRead += before.windowsRead;
        now.trades.receipts = [...before.receipts, ...now.trades.receipts];
        now.notes.push(`Read again from ${restart}, two months before this wallet's earliest trade found, because the token's history starts much earlier.`);
      } catch (err) { if (!(err instanceof HttpError)) throw err; }
      status.delete(stat.address); tell();
    }
  }

  // 4. AVOID.NET's records for each position.
  if (positions.length) progress("Checking AVOID.NET's records…");
  for (const pos of positions) {
    const page = await deps.avoid.pageForToken(pos.mint).catch(() => null);
    if (!page) continue;
    keep(page);
    const inv: any = page.data;
    pos.avoid = { slug: inv.slug, url: `${deps.avoidSiteUrl ?? "https://avoid.net"}/${inv.slug}`, trustScore: typeof inv.trust_score === "number" ? inv.trust_score : null, receipt: page.receipt.id };
  }

  // Totals over the positions with a full comparison.
  // Totals only over positions where every buy and sell the PnL counts was found.
  const compared = positions.filter((p) => p.trades.complete && p.sol && p.sol.yoursUsd !== null);
  const totals = compared.length
    ? {
        positionsCompared: compared.length,
        spentUsd: compared.reduce((a, p) => a + p.sol!.spentUsd, 0),
        yoursUsd: compared.reduce((a, p) => a + p.sol!.yoursUsd!, 0),
        solUsd: compared.reduce((a, p) => a + p.sol!.solUsd, 0),
        positionsAheadOfSol: compared.filter((p) => p.sol!.yoursUsd! > p.sol!.solUsd).length,
      }
    : null;

  const analysis: Analysis = {
    wallet, asOf: new Date(now()).toISOString(), empty: stats.length === 0,
    headline: { ...head, walletWide, pagesRead, tokensRead, partial, receipts: pnlReceipts },
    solNow, totals, positions, summaryText: "", cost, limits: LIMITS, receipts: [...receipts.values()],
  };
  analysis.summaryText = summaryText(analysis);
  return analysis;
}

const numOrNull = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

function stopReason(s: Position["trades"]["stoppedBy"]): string {
  return {
    complete: "all found", reached_today: "read up to today", window_cap: `stopped after ${LIMITS.windowsPerToken} months to keep the cost down`,
    call_budget: "the analysis reached its request budget", none_found: `no trades in the first ${LIMITS.emptyWindowsToGiveUp} months read`, page_cap: `more than ${LIMITS.pagesPerWindow * 300} trades in a month; only the first ${LIMITS.pagesPerWindow * 300} were read`, no_prices: "no daily prices",
  }[s];
}

async function readTrades(
  cg: CoinGecko, wallet: string, stat: TokenStat, startDay: string, today: string,
  cost: { tradeCalls: number }, keep: <T>(s: Sourced<T> | null) => Sourced<T> | null, onWindow: (n: number) => void,
): Promise<{ list: Trade[]; summary: Pick<Position["trades"], "found" | "complete" | "windowsRead" | "receipts" | "stoppedBy" | "startDay"> }> {
  const seen = new Map<string, Trade>();
  const recs: string[] = [];
  const count = () => { let b = 0, s = 0; for (const t of seen.values()) t.side === "buy" ? b++ : s++; return { buys: b, sells: s }; };
  const done = () => { const c = count(); return c.buys >= stat.buyCount && c.sells >= stat.sellCount; };
  const endSec = Date.parse(`${addDays(today, 1)}T00:00:00Z`) / 1000;
  let pageCapped = false;

  const readWindow = async (from: number): Promise<"ok" | "budget"> => {
    let cursor: string | undefined;
    for (let p = 0; p < LIMITS.pagesPerWindow; p++) {
      if (cost.tradeCalls >= LIMITS.tradeCalls) return "budget";
      cost.tradeCalls++;
      const r = keep(await soft(cg.walletTrades(wallet, { token: stat.address, from: String(from), to: String(Math.min(from + WINDOW_SECONDS - 1, endSec)), cursor, perPage: 300 })));
      if (!r) return "ok";
      recs.push(r.receipt.id);
      for (const raw of (r.data as any)?.data ?? []) { const t = parseTrade(raw, stat.address, r.receipt.id); if (t) seen.set(t.id, t); }
      cursor = (r.data as any)?.meta?.next_cursor ?? undefined;
      if (!cursor) return "ok";
    }
    pageCapped = true;
    return "ok";
  };

  const start = Date.parse(`${startDay}T00:00:00Z`) / 1000;
  let windows = 0;
  let stoppedBy: Position["trades"]["stoppedBy"] = "reached_today";
  for (let from = start; from < endSec; from += WINDOW_SECONDS) {
    if (windows >= LIMITS.windowsPerToken) { stoppedBy = "window_cap"; break; }
    windows++;
    onWindow(windows);
    if ((await readWindow(from)) === "budget") { stoppedBy = "call_budget"; break; }
    if (done()) { stoppedBy = "complete"; break; }
    if (windows >= LIMITS.emptyWindowsToGiveUp && seen.size === 0) { stoppedBy = "none_found"; break; }
  }
  // Buys still missing: they may predate the first daily price. Look a little further back.
  if (stoppedBy !== "complete" && stoppedBy !== "call_budget" && count().buys < stat.buyCount) {
    const before = stoppedBy;
    for (let k = 1; k <= LIMITS.windowsBefore; k++) {
      windows++;
      onWindow(windows);
      if ((await readWindow(start - k * WINDOW_SECONDS)) === "budget") { stoppedBy = "call_budget"; break; }
      if (done()) { stoppedBy = "complete"; break; }
    }
    if (stoppedBy !== "complete" && stoppedBy !== "call_budget") stoppedBy = before;
  }
  if (stoppedBy !== "complete" && pageCapped) stoppedBy = "page_cap";
  const list = [...seen.values()].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  const found = count();
  return { list, summary: { found, complete: found.buys >= stat.buyCount && found.sells >= stat.sellCount, windowsRead: windows, receipts: recs, stoppedBy, startDay } };
}

export function summaryText(a: Analysis): string {
  const h = a.headline;
  if (a.empty) return "CoinGecko has no token trades on record for this wallet.";
  const lines = [
    `What did my meme coins really do for me? ${h.tokensTraded} tokens traded${h.partial ? " (among the first " + h.tokensRead + " read)" : ""}; ${h.inProfit} ended in profit.`,
    `Profit and loss on them: ${signedUsd(h.totalUsd)} (${signedUsd(h.realizedUsd)} taken, ${signedUsd(h.unrealizedUsd)} on paper).`,
  ];
  if (a.totals) lines.push(`${a.totals.positionsCompared} of my biggest positions: ${usd(a.totals.spentUsd)} put in, ${usd(a.totals.yoursUsd)} back (sales plus anything unsold at today's price). The same money in SOL on the same days: ${usd(a.totals.solUsd)}.`);
  lines.push(`Data provided by CoinGecko. Receipts: ${HINDSIGHT_URL}${a.wallet}`);
  return lines.join("\n");
}
