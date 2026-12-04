/**
 * One analysis of one Solana wallet:
 *   1. CoinGecko's profit and loss per token, losers first;
 *   2. for the biggest losses, the warning signs that were visible on the day of the
 *      first purchase (dated data only), what the price did after, and facts known
 *      only today (kept apart);
 *   3. the repeated signs across those losses;
 *   4. current holdings, to hand to Sentinel;
 *   5. a secondary comparison: the biggest positions against the same money in SOL;
 *   6. "what Sentinel would have told you": Sentinel's measured rules replayed day by day
 *      over the biggest losses and wins while they were held (replay.ts).
 * Every figure points at the receipts of the responses it came from.
 */
import type { CoinGecko } from "../../engine/src/coingecko.js";
import type { AvoidClient } from "../../engine/src/avoid.js";
import { HttpError } from "../../engine/src/http.js";
import type { Receipt, Sourced } from "../../engine/src/receipts.js";
import { fromMarketChart, fromOhlcv, fromHoldersChart, valueOnOrBefore, firstDay, lastDay, type DailySeries } from "../../engine/src/series.js";
import { addDays, dayOf } from "../../engine/src/dates.js";
import type { Thresholds } from "./signals.js";
import {
  compareWithSol, headline, isMemeCandidate, parseTokenStat, parseTrade, pickPositions, timing, timingText, usdRange,
  type Headline, type SolComparison, type Timing, type TokenStat, type Trade,
} from "./calc.js";
import {
  avoidEventSign, avoidPageSign, holdersSign, liquiditySign, movesAfter, patterns, priceVsSolSign, LIQUIDITY_EVENTS_FROM, LOOKBACK_DAYS,
  type AvoidPageInput, type DatedSign, type LiquidityEvent, type LiquidityInput, type Pattern,
} from "./dating.js";
import { replayPosition, replaySummary, type ReplayResult, type ReplaySummary } from "./replay.js";

export const LIMITS = {
  /** PnL pages of 300 tokens each. Wallet-wide totals come from page 1 regardless. */
  pnlPages: 5,
  /** Losses examined in depth (dated warning signs). */
  losses: 10,
  /** Positions compared with SOL (biggest money put in). */
  positions: 10,
  /** Tokens listed in the profit-and-loss table. */
  tokensListed: 300,
  /** 30-day windows of trades read per token (CoinGecko allows at most 30 days per request). */
  windowsPerToken: 18,
  /** Stop early when this many windows from the start held no trades at all. */
  emptyWindowsToGiveUp: 6,
  /** Extra windows read before the token's first daily price, when buys are still missing. */
  windowsBefore: 2,
  /** Pages of 300 trades per window. */
  pagesPerWindow: 3,
  /** Trade requests per analysis, across all tokens. */
  tradeCalls: 150,
  /** Pages of liquidity events read per pool. */
  liquidityPages: 4,
  /** Current holdings handed to Sentinel. */
  holdings: 25,
  /** Tokens worked on at the same time. */
  concurrency: 4,
  /** Biggest wins replayed against Sentinel's rules (with the biggest losses). */
  wins: 10,
  /** Extra trade requests for Sentinel's what-if (finishing the trade history of losses and wins), separate from tradeCalls. */
  replayTradeCalls: 100,
} as const;

const WINDOW_SECONDS = 30 * 86_400;
export const SENTINEL_BRIEF = "https://avoid-sentinel-production.up.railway.app/#/?mint=";
export const SENTINEL_WATCH = "https://avoid-sentinel-production.up.railway.app/#/watch?add=";
export const HINDSIGHT_HOME = "https://wallet-hindsight-production.up.railway.app/";

type StoppedBy = "complete" | "first_buy_found" | "reached_today" | "window_cap" | "call_budget" | "page_cap" | "no_prices" | "none_found";

export interface TradesRead {
  mode: "full" | "first_buy";
  expected: { buys: number; sells: number };
  found: { buys: number; sells: number };
  complete: boolean;
  windowsRead: number;
  firstBuyDay: string | null;
  /** Day of the last trade found (buy or sell). In first-buy mode reading stops early, so this is not the last trade. */
  lastTradeDay: string | null;
  /** The pool of the first buy found. */
  firstBuyPool: string | null;
  receipts: string[];
  startDay: string;
  stoppedBy: StoppedBy;
}

export interface TokenRow { mint: string; symbol: string | null; name: string | null; realizedUsd: number; unrealizedUsd: number | null; totalUsd: number; buyUsd: number; avgBuyPriceUsd: number | null; buyCount: number; sellCount: number; receipt: string }

export interface TodayFact { key: string; label: string; text: string; receipt: string }

export interface Loss {
  mint: string;
  symbol: string | null;
  name: string | null;
  pnl: TokenStat;
  totalUsd: number;
  pnlReceipt: string;
  priceSource: Position["priceSource"];
  priceReceipts: string[];
  firstBuy: { day: string; time: string; usd: number; tx: string; pool: string | null; receipt: string } | null;
  trades: TradesRead | null;
  /** Dated signs: computed only from data dated before the purchase day. */
  signs: DatedSign[];
  visibleCount: number;
  avoidEvents: { date: string; event: string; source_url?: string }[];
  after: ReturnType<typeof movesAfter> | null;
  /** Known only from today's data. Never counted as a sign that was there at purchase. */
  today: TodayFact[];
  avoid: { slug: string; url: string; trustScore: number | null; receipt: string } | null;
  sentinelUrl: string;
  notes: string[];
}

export interface Position {
  mint: string;
  symbol: string | null;
  name: string | null;
  pnl: TokenStat;
  pnlReceipt: string;
  priceSource: "coingecko_market_chart" | "onchain_ohlcv" | null;
  priceReceipts: string[];
  trades: TradesRead;
  sol: SolComparison | null;
  timing: Timing | null;
  timingText: string;
  avoid: { slug: string; url: string; trustScore: number | null; receipt: string } | null;
  sentinelUrl: string;
  notes: string[];
}

export interface ReplayRow extends ReplayResult {
  mint: string;
  symbol: string | null;
  name: string | null;
  side: "loss" | "win";
  /** CoinGecko's realized + unrealized result. */
  actualUsd: number;
  pnlReceipt: string;
  /** Receipts for the price and SOL rules, the holder rule, and the trades. */
  priceReceipts: string[];
  holderReceipts: string[];
  tradeReceipts: string[];
  notes: string[];
}

export interface Holding { mint: string; symbol: string | null; name: string | null; valueUsd: number; sentinelUrl: string }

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
  /** Meme tokens, worst result first (CoinGecko's figures as given). */
  tokens: TokenRow[];
  tokensListedCapped: boolean;
  losses: Loss[];
  lossesTotal: number;
  patterns: Pattern[];
  holdings: Holding[];
  holdingsReceipt: string | null;
  watchUrl: string | null;
  solNow: { priceUsd: number; day: string; receipt: string } | null;
  totals: { positionsCompared: number; spentUsd: number; yoursUsd: number; solUsd: number; positionsAheadOfSol: number } | null;
  positions: Position[];
  /** For sharing: no address, no exact amounts. */
  share: { lines: string[] };
  summaryText: string;
  /** What Sentinel would have told you: the biggest losses, then the biggest wins. */
  replay: { rows: ReplayRow[]; summary: ReplaySummary; thresholdsAsOf: string | null } | null;
  /** All requests; `replay` is the part made only for Sentinel's what-if (already included in the totals). */
  cost: { coingeckoCalls: number; coingeckoFromCache: number; tradeCalls: number; seconds: number; replay: { coingeckoCalls: number; coingeckoFromCache: number; tradeCalls: number } };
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
const numOrNull = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const resultOf = (t: TokenStat) => t.realizedUsd + (t.unrealizedUsd ?? 0);

interface TokenData { price: DailySeries; volume: DailySeries | null; priceSource: Position["priceSource"]; priceReceipts: string[]; info: any; infoReceipt: string | null }

export async function analyzeWallet(wallet: string, deps: AnalyzeDeps): Promise<Analysis> {
  const now = deps.now ?? Date.now;
  const t0 = now();
  const today = dayOf(t0);
  const progress = deps.onProgress ?? (() => {});
  const avoidSite = deps.avoidSiteUrl ?? "https://avoid.net";
  const receipts = new Map<string, Receipt>();
  const cost: Analysis["cost"] = { coingeckoCalls: 0, coingeckoFromCache: 0, tradeCalls: 0, seconds: 0, replay: { coingeckoCalls: 0, coingeckoFromCache: 0, tradeCalls: 0 } };
  const makeKeep = (also?: { coingeckoCalls: number; coingeckoFromCache: number }) => <T>(s: Sourced<T> | null): Sourced<T> | null => {
    if (!s) return s;
    receipts.set(s.receipt.id, s.receipt);
    if (s.receipt.source === "coingecko") {
      if (s.receipt.fromCache) { cost.coingeckoFromCache++; if (also) also.coingeckoFromCache++; }
      else { cost.coingeckoCalls++; if (also) also.coingeckoCalls++; }
    }
    return s;
  };
  const keep = makeKeep();
  /** Counts a request as made for Sentinel's what-if as well as in the totals. */
  const keepReplay = makeKeep(cost.replay);

  // 1. Profit and loss, all pages up to the cap, and current holdings.
  const stats: TokenStat[] = [];
  const statReceipt = new Map<string, string>();
  const pnlReceipts: string[] = [];
  let walletWide: Analysis["headline"]["walletWide"] = { realizedUsd: null, unrealizedUsd: null, totalTokens: null };
  let pagesRead = 0;
  for (let page = 1; page <= LIMITS.pnlPages; page++) {
    progress(`Reading profit and loss${page > 1 ? ` (page ${page})` : ""}…`);
    const r = keep(await soft(deps.cgWallet.walletPnl(wallet, { page, perPage: 300, sort: PNL_SORT })));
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
  const memes = stats.filter(isMemeCandidate);
  const tokenRows: TokenRow[] = memes
    .map((t) => ({ mint: t.address, symbol: t.symbol, name: t.name, realizedUsd: t.realizedUsd, unrealizedUsd: t.unrealizedUsd, totalUsd: resultOf(t), buyUsd: t.buyUsd, avgBuyPriceUsd: t.avgBuyPriceUsd, buyCount: t.buyCount, sellCount: t.sellCount, receipt: statReceipt.get(t.address)! }))
    .sort((a, b) => a.totalUsd - b.totalUsd);

  const holdings: Holding[] = [];
  let holdingsReceipt: string | null = null;
  if (stats.length) {
    progress("Reading current holdings…");
    const bal = keep(await soft(deps.cgWallet.walletBalances(wallet)));
    if (bal) {
      holdingsReceipt = bal.receipt.id;
      for (const x of ((bal.data as any)?.data?.attributes?.balances ?? []) as any[]) {
        if (typeof x?.address !== "string" || !isMemeCandidate({ address: x.address, symbol: x.symbol ?? null })) continue;
        holdings.push({ mint: x.address, symbol: x.symbol ?? null, name: x.name ?? null, valueUsd: Number(x.value_usd ?? 0) || 0, sentinelUrl: SENTINEL_BRIEF + x.address });
      }
      holdings.sort((a, b) => b.valueUsd - a.valueUsd);
      holdings.splice(LIMITS.holdings);
    }
  }

  const lossStats = memes.filter((t) => resultOf(t) < 0 && t.buyCount > 0).sort((a, b) => resultOf(a) - resultOf(b));
  const pickedLosses = lossStats.slice(0, LIMITS.losses);
  const pickedPositions = pickPositions(stats, LIMITS.positions);
  const pickedWins = memes.filter((t) => resultOf(t) > 0 && t.buyCount > 0).sort((a, b) => resultOf(b) - resultOf(a)).slice(0, LIMITS.wins);
  const fullTrades = new Set(pickedPositions.map((p) => p.address));

  // 2. SOL's daily price history (one request, shared).
  const anyDepth = pickedLosses.length + pickedPositions.length + pickedWins.length > 0;
  const solChart = anyDepth ? (progress("Reading SOL's daily prices…"), keep(await soft(deps.cg.coinMarketChart("solana", "max")))) : null;
  const solSeries: DailySeries = solChart ? fromMarketChart((solChart.data as any).prices) : new Map();
  const solLast = lastDay(solSeries);
  const solNow = solChart && solLast ? { priceUsd: solSeries.get(solLast)!, day: solLast, receipt: solChart.receipt.id } : null;

  // Per-analysis memos so a token studied twice is read once.
  const tokenDataMemo = new Map<string, Promise<TokenData>>();
  const tokenData = (stat: TokenStat, k = keep) => {
    let p = tokenDataMemo.get(stat.address);
    if (!p) { p = readTokenData(deps.cg, stat.address, k); tokenDataMemo.set(stat.address, p); }
    return p;
  };
  const holdersMemo = new Map<string, Promise<Sourced<any> | null>>();
  const holdersChart = (mint: string, k = keep) => {
    let p = holdersMemo.get(mint);
    if (!p) { p = soft(deps.cg.holdersChart(mint, "max")).then((r) => k(r)); holdersMemo.set(mint, p); }
    return p;
  };
  const tradesMemo = new Map<string, Promise<TradesResult>>();
  /** The latest trade read of each token (a second pass replaces the first). */
  const tradesByMint = new Map<string, TradesResult>();
  const trades = (stat: TokenStat, startDay: string, onWindow: (n: number) => void) => {
    const mode = fullTrades.has(stat.address) ? "full" : "first_buy";
    const k = `${stat.address}|${startDay}`;
    let p = tradesMemo.get(k);
    if (!p) {
      p = readTrades(deps.cgWallet, wallet, stat, mode, startDay, today, { used: cost, max: LIMITS.tradeCalls }, keep, onWindow);
      p.then((r) => tradesByMint.set(stat.address, r), () => {});
      tradesMemo.set(k, p);
    }
    return p;
  };
  const avoidMemo = new Map<string, Promise<Sourced<any> | null>>();
  const avoidPage = (mint: string) => {
    let p = avoidMemo.get(mint);
    if (!p) { p = deps.avoid.pageForToken(mint).catch(() => null) as Promise<Sourced<any> | null>; avoidMemo.set(mint, p); }
    return p;
  };

  const status = new Map<string, string>();
  let finished = 0;
  const jobsTotal = pickedLosses.length + pickedPositions.length;
  const tell = () => progress(`Studying your biggest losses and positions (${finished} of ${jobsTotal} done)… ${[...status.values()].join(" · ")}`);

  // 3a. Losses: what was visible on the day of the first purchase.
  const losses: Loss[] = [];
  const lossWork = async (stat: TokenStat, startOverride?: string) => {
    const label = stat.symbol ?? stat.address.slice(0, 6);
    const loss: Loss = {
      mint: stat.address, symbol: stat.symbol, name: stat.name, pnl: stat, totalUsd: resultOf(stat), pnlReceipt: statReceipt.get(stat.address)!,
      priceSource: null, priceReceipts: [], firstBuy: null, trades: null, signs: [], visibleCount: 0, avoidEvents: [], after: null, today: [], avoid: null,
      sentinelUrl: SENTINEL_BRIEF + stat.address, notes: [],
    };
    losses[pickedLosses.indexOf(stat)] = loss;
    status.set(stat.address, `${label}: prices`); tell();
    const td = await tokenData(stat);
    loss.priceSource = td.priceSource; loss.priceReceipts = td.priceReceipts;
    loss.today = todayFacts(td.info, td.infoReceipt);
    const pagePromise = avoidPage(stat.address);
    if (!td.price.size) { loss.notes.push("CoinGecko has no daily prices for this token, so the purchase day could not be placed."); }
    else {
      const start = startOverride && startOverride > firstDay(td.price)! ? startOverride : addDays(firstDay(td.price)!, -3);
      const tr = await trades(stat, start, (w) => { status.set(stat.address, `${label}: trades, month ${w}`); tell(); });
      loss.trades = tr.read;
      const fb = tr.list.find((t) => t.side === "buy" && !t.anomalous);
      if (!fb) loss.notes.push(`CoinGecko returned no buy of this token for this wallet (${stopReason(tr.read.stoppedBy)}), so the purchase day is unknown and no sign is dated.`);
      else {
        loss.firstBuy = { day: fb.day, time: fb.time, usd: fb.usd, tx: fb.tx, pool: fb.pool, receipt: fb.receiptId };
        const D = fb.day;
        status.set(stat.address, `${label}: signs before ${D}`); tell();
        const hc = await holdersChart(stat.address);
        const holders = hc ? fromHoldersChart((hc.data as any)?.data?.attributes?.token_holders_list) : null;
        const rules = deps.thresholds?.rules ?? {};
        const solIds = solChart ? [solChart.receipt.id] : [];
        loss.signs.push(holdersSign(holders, D, rules.holders_14d ?? null, hc ? [hc.receipt.id] : []));
        loss.signs.push(priceVsSolSign(td.price, solSeries, D, rules.price_vs_sol_14d ?? null, [...td.priceReceipts, ...solIds]));
        const liq = addDays(D, -LOOKBACK_DAYS) >= LIQUIDITY_EVENTS_FROM ? await readLiquidity(deps.cg, fb.pool, D, keep) : { input: { state: "no_pool" } as LiquidityInput, receipts: [] };
        loss.signs.push(liquiditySign(liq.input, D, liq.receipts));
        const page = await pagePromise;
        const pageIn: AvoidPageInput | null = page ? { slug: page.data.slug, createdAt: page.data.created_at ?? null, timeline: page.data.timeline ?? [] } : null;
        const pageIds = page ? [page.receipt.id] : [];
        const ev = avoidEventSign(pageIn, D, pageIds);
        loss.avoidEvents = ev.events;
        const { events: _events, ...evSign } = ev;
        loss.signs.push(evSign);
        loss.signs.push(avoidPageSign(pageIn, D, pageIds));
        loss.visibleCount = loss.signs.filter((s) => s.status === "visible").length;
        loss.after = movesAfter(td.price, solSeries, D, today);
      }
    }
    const page = await pagePromise;
    if (page) { keep(page); loss.avoid = { slug: page.data.slug, url: `${avoidSite}/${page.data.slug}`, trustScore: typeof page.data.trust_score === "number" ? page.data.trust_score : null, receipt: page.receipt.id }; }
  };

  // 3b. Biggest positions against the same money in SOL (secondary).
  const positions: Position[] = [];
  const positionWork = async (stat: TokenStat, startOverride?: string) => {
    const label = stat.symbol ?? stat.address.slice(0, 6);
    const pos: Position = {
      mint: stat.address, symbol: stat.symbol, name: stat.name, pnl: stat, pnlReceipt: statReceipt.get(stat.address)!, priceSource: null, priceReceipts: [],
      trades: { mode: "full", expected: { buys: stat.buyCount, sells: stat.sellCount }, found: { buys: 0, sells: 0 }, complete: false, windowsRead: 0, firstBuyDay: null, lastTradeDay: null, firstBuyPool: null, receipts: [], startDay: today, stoppedBy: "no_prices" },
      sol: null, timing: null, timingText: "—", avoid: null, sentinelUrl: SENTINEL_BRIEF + stat.address, notes: [],
    };
    positions[pickedPositions.indexOf(stat)] = pos;
    status.set(stat.address, `${label}: prices`); tell();
    const td = await tokenData(stat);
    pos.priceSource = td.priceSource; pos.priceReceipts = td.priceReceipts;
    const pagePromise = avoidPage(stat.address);
    if (!td.price.size) pos.notes.push("CoinGecko has no daily prices for this token, so its trades were not compared.");
    else {
      const start = startOverride && startOverride > firstDay(td.price)! ? startOverride : addDays(firstDay(td.price)!, -3);
      const tr = await trades(stat, start, (w) => { status.set(stat.address, `${label}: trades, month ${w}`); tell(); });
      pos.trades = tr.read;
      if (tr.read.found.buys + tr.read.found.sells === 0) pos.notes.push(`CoinGecko returned none of this token's ${stat.buyCount} buys and ${stat.sellCount} sells (${stopReason(tr.read.stoppedBy)}), so it was not compared.`);
      else if (!tr.read.complete) pos.notes.push(`Found ${tr.read.found.buys} of ${stat.buyCount} buys and ${tr.read.found.sells} of ${stat.sellCount} sells (${stopReason(tr.read.stoppedBy)}); the SOL comparison uses the trades found.`);
      const tokenNow = valueOnOrBefore(td.price, today, 2)?.value ?? null;
      if (solNow && tr.read.found.buys) {
        pos.sol = compareWithSol(tr.list, solSeries, { solNow: solNow.priceUsd, tokenNow });
        if (pos.sol.skipped.anomalous) pos.notes.push(`${pos.sol.skipped.anomalous} trade(s) CoinGecko marks as anomalous were left out of the comparison.`);
      }
      if (tr.read.firstBuyDay) {
        pos.timing = timing(td.price, tr.read.firstBuyDay, stat.sellCount > 0 ? stat.avgSellPriceUsd : null, stat.avgBuyPriceUsd);
        const stillHeld = stat.unrealizedUsd !== null && stat.unrealizedUsd !== 0;
        pos.timingText = timingText(pos.timing, stat.sellCount > 0, stillHeld);
      }
    }
    const page = await pagePromise;
    if (page) { keep(page); pos.avoid = { slug: page.data.slug, url: `${avoidSite}/${page.data.slug}`, trustScore: typeof page.data.trust_score === "number" ? page.data.trust_score : null, receipt: page.receipt.id }; }
  };

  type Job = { stat: TokenStat; kind: "loss" | "position" };
  // Interleave so both sections progress together.
  const jobs: Job[] = [];
  for (let i = 0; i < Math.max(pickedLosses.length, pickedPositions.length); i++) {
    if (pickedLosses[i]) jobs.push({ stat: pickedLosses[i]!, kind: "loss" });
    if (pickedPositions[i]) jobs.push({ stat: pickedPositions[i]!, kind: "position" });
  }
  const runJob = async (j: Job, start?: string) => {
    try { await (j.kind === "loss" ? lossWork(j.stat, start) : positionWork(j.stat, start)); }
    catch (err) {
      if (!(err instanceof HttpError)) throw err;
      const target = j.kind === "loss" ? losses[pickedLosses.indexOf(j.stat)] : positions[pickedPositions.indexOf(j.stat)];
      target?.notes.push(`CoinGecko answered ${err.status} while reading this token, so it is only partly analysed.`);
    }
    status.delete(j.stat.address);
  };
  const queue = [...jobs];
  await Promise.all(Array.from({ length: Math.min(LIMITS.concurrency, queue.length) }, async () => {
    for (let j = queue.shift(); j; j = queue.shift()) { await runJob(j); finished++; tell(); }
  }));

  // Second pass: a token listed long before this wallet traded it can run out of months
  // before reaching the wallet's trades. Start those again two months before the
  // earliest buy found on any other token.
  const earliest = [...losses.map((l) => l?.firstBuy?.day), ...positions.map((p) => p?.trades.firstBuyDay)].filter((d): d is string => !!d).sort()[0];
  if (earliest) {
    const restart = addDays(earliest, -60);
    const again = jobs.filter((j) => {
      const tr = j.kind === "loss" ? losses[pickedLosses.indexOf(j.stat)]?.trades : positions[pickedPositions.indexOf(j.stat)]?.trades;
      return tr && tr.stoppedBy === "none_found" && tr.startDay < restart;
    });
    const q2 = [...again];
    await Promise.all(Array.from({ length: Math.min(LIMITS.concurrency, q2.length) }, async () => {
      for (let j = q2.shift(); j; j = q2.shift()) {
        status.set(j.stat.address, `${j.stat.symbol ?? ""}: second look`); tell();
        await runJob(j, restart);
        const target = j.kind === "loss" ? losses[pickedLosses.indexOf(j.stat)] : positions[pickedPositions.indexOf(j.stat)];
        target?.notes.push(`Trades read again from ${restart}, two months before this wallet's earliest buy found, because the token's history starts much earlier.`);
      }
    }));
  }

  // 4. What Sentinel would have told you: its rules replayed over the biggest losses and wins.
  const replay = await sentinelReplay();
  async function sentinelReplay(): Promise<Analysis["replay"]> {
    const set = [...pickedLosses.map((stat) => ({ stat, side: "loss" as const })), ...pickedWins.map((stat) => ({ stat, side: "win" as const }))];
    if (!set.length) return null;
    const held = new Set(holdings.map((h) => h.mint));
    const rows: ReplayRow[] = new Array(set.length);
    let done = 0;
    const work = async ({ stat, side }: (typeof set)[number], idx: number) => {
      const label = stat.symbol ?? stat.address.slice(0, 6);
      const row: ReplayRow = {
        mint: stat.address, symbol: stat.symbol, name: stat.name, side, actualUsd: resultOf(stat), pnlReceipt: statReceipt.get(stat.address)!,
        priceReceipts: [], holderReceipts: [], tradeReceipts: [], notes: [],
        ...replayPosition({ price: new Map(), sol: solSeries, holders: null, thresholds: deps.thresholds, trades: [], tradesComplete: false, stillHeld: false, today, actualUsd: resultOf(stat) }),
      };
      rows[idx] = row;
      try {
        status.set(stat.address, `${label}: Sentinel's rules`); progress(`Replaying Sentinel's rules (${done} of ${set.length} done)… ${[...status.values()].join(" · ")}`);
        const td = await tokenData(stat, keepReplay);
        if (!td.price.size) { row.detail = "CoinGecko has no daily prices for this token, so its rules could not be replayed."; row.priceReceipts = td.priceReceipts; return; }
        // Trades: reuse what was read; finish a first-buy-only read, or read a new win in full.
        let tr = tradesByMint.get(stat.address) ?? null;
        const budget = { used: cost.replay, max: LIMITS.replayTradeCalls };
        if (tr && !tr.read.complete && tr.read.mode === "first_buy" && tr.read.stoppedBy === "first_buy_found") {
          tr = await readTrades(deps.cgWallet, wallet, stat, "full", tr.read.startDay, today, budget, keepReplay, () => {}, tr);
        } else if (!tr) {
          const start = addDays(firstDay(td.price)!, -3);
          tr = await readTrades(deps.cgWallet, wallet, stat, "full", start, today, budget, keepReplay, () => {});
          // Same second look as above: a token listed long before this wallet traded it.
          if (tr.read.stoppedBy === "none_found" && earliest && start < addDays(earliest, -60)) {
            tr = await readTrades(deps.cgWallet, wallet, stat, "full", addDays(earliest, -60), today, budget, keepReplay, () => {});
          }
        }
        const hc = await holdersChart(stat.address, keepReplay);
        const holders = hc ? fromHoldersChart((hc.data as any)?.data?.attributes?.token_holders_list) : null;
        const stillHeld = held.has(stat.address) || (stat.unrealizedUsd !== null && stat.unrealizedUsd !== 0);
        Object.assign(row, replayPosition({ price: td.price, sol: solSeries, holders, thresholds: deps.thresholds, trades: tr.list, tradesComplete: tr.read.complete, stillHeld, today, actualUsd: resultOf(stat) }));
        row.priceReceipts = [...td.priceReceipts, ...(solChart ? [solChart.receipt.id] : [])];
        row.holderReceipts = hc ? [hc.receipt.id] : [];
        row.tradeReceipts = tr.read.receipts;
        if (!tr.read.complete) row.notes.push(`Found ${tr.read.found.buys} of ${stat.buyCount} buys and ${tr.read.found.sells} of ${stat.sellCount} sells (${stopReason(tr.read.stoppedBy)}).`);
        if (!holders || !holders.size) row.notes.push("CoinGecko has no holder history for this token, so the holder rule could not be checked.");
      } catch (err) {
        if (!(err instanceof HttpError)) throw err;
        row.notes.push(`CoinGecko answered ${err.status} while reading this token, so the rules were not replayed.`);
      } finally {
        status.delete(stat.address); done++;
      }
    };
    const q = set.map((x, i) => [x, i] as const);
    await Promise.all(Array.from({ length: Math.min(LIMITS.concurrency, q.length) }, async () => {
      for (let j = q.shift(); j; j = q.shift()) await work(j[0], j[1]);
    }));
    return { rows, summary: replaySummary(rows), thresholdsAsOf: deps.thresholds?.asOf ?? null };
  }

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

  const dated = losses.filter((l) => l.firstBuy);
  const pats = dated.length ? patterns(dated, losses.length) : [];
  cost.seconds = Math.round((now() - t0) / 1000);
  const analysis: Analysis = {
    wallet, asOf: new Date(t0).toISOString(), empty: stats.length === 0 && holdings.length === 0,
    headline: { ...head, walletWide, pagesRead, tokensRead, partial, receipts: pnlReceipts },
    tokens: tokenRows.slice(0, LIMITS.tokensListed), tokensListedCapped: tokenRows.length > LIMITS.tokensListed,
    losses, lossesTotal: lossStats.length, patterns: pats,
    holdings, holdingsReceipt, watchUrl: holdings.length ? SENTINEL_WATCH + holdings.map((h) => h.mint).join(",") : null,
    solNow, totals, positions, share: { lines: [] }, summaryText: "", replay, cost, limits: LIMITS, receipts: [...receipts.values()],
  };
  analysis.share.lines = shareLines(analysis);
  analysis.summaryText = [...analysis.share.lines, HINDSIGHT_HOME].join("\n");
  return analysis;
}

async function readTokenData(cg: CoinGecko, mint: string, keep: <T>(s: Sourced<T> | null) => Sourced<T> | null): Promise<TokenData> {
  const out: TokenData = { price: new Map(), volume: null, priceSource: null, priceReceipts: [], info: null, infoReceipt: null };
  const info = keep(await soft(cg.tokenInfo(mint)));
  out.info = (info?.data as any)?.data?.attributes ?? null;
  out.infoReceipt = info?.receipt.id ?? null;
  const coinId: string | null = out.info?.coingecko_coin_id ?? null;
  if (coinId) {
    const mc = keep(await soft(cg.coinMarketChart(coinId, "max")));
    if (mc) { out.price = fromMarketChart((mc.data as any).prices); out.volume = fromMarketChart((mc.data as any).total_volumes); out.priceSource = "coingecko_market_chart"; out.priceReceipts.push(mc.receipt.id); }
  }
  if (!out.price.size) {
    const oh = keep(await soft(cg.tokenOhlcv(mint, "day", { limit: 1000 })));
    const list: number[][] = (oh?.data as any)?.data?.attributes?.ohlcv_list ?? [];
    if (oh && list.length) { out.price = fromOhlcv(list); out.volume = new Map(list.map((r) => [dayOf(r[0]! * 1000), r[5]!] as [string, number])); out.priceSource = "onchain_ohlcv"; out.priceReceipts.push(oh.receipt.id); }
  }
  return out;
}

/** Facts from today's token info. Shown labelled "today"; never counted as signs at purchase. */
export function todayFacts(attr: any, receipt: string | null): TodayFact[] {
  if (!attr || !receipt) return [];
  const out: TodayFact[] = [];
  const top10 = numOrNull(attr?.holders?.distribution_percentage?.top_10);
  if (top10 !== null) out.push({ key: "top10", label: "Top 10 wallets' share", text: `The 10 largest wallets hold ${top10.toFixed(1)}% of the supply.`, receipt });
  if (attr.mint_authority && attr.mint_authority !== "no") out.push({ key: "mint_authority", label: "Mint authority", text: "The creator can still mint more tokens.", receipt });
  if (attr.freeze_authority && attr.freeze_authority !== "no") out.push({ key: "freeze_authority", label: "Freeze authority", text: "The creator can still freeze wallets.", receipt });
  const dev = numOrNull(attr.developer_holding_percentage);
  if (dev !== null) out.push({ key: "dev_share", label: "Developer's share", text: `The developer wallet holds ${dev.toFixed(1)}% of the supply.`, receipt });
  return out;
}

async function readLiquidity(cg: CoinGecko, pool: string | null, purchaseDay: string, keep: <T>(s: Sourced<T> | null) => Sourced<T> | null): Promise<{ input: LiquidityInput; receipts: string[] }> {
  if (!pool) return { input: { state: "no_pool" }, receipts: [] };
  const from = addDays(purchaseDay, -LOOKBACK_DAYS);
  const events: LiquidityEvent[] = [];
  const recs: string[] = [];
  let cursor: string | undefined;
  for (let p = 0; p < LIMITS.liquidityPages; p++) {
    let r: Sourced<any> | null;
    try { r = keep(await cg.liquidityEvents(pool, { perPage: 50, cursor })); }
    catch (e) { if (e instanceof HttpError && e.status === 400) return { input: { state: "unsupported" }, receipts: [] }; throw e; }
    if (!r) break;
    recs.push(r.receipt.id);
    for (const x of (r.data?.data ?? []) as any[]) {
      const a = x?.attributes;
      if (!a || (a.kind !== "add" && a.kind !== "remove")) continue;
      const usd = (Number(a.base_token_amount) || 0) * (Number(a.base_token_price_in_usd) || 0) + (Number(a.quote_token_amount) || 0) * (Number(a.quote_token_price_in_usd) || 0);
      events.push({ time: String(a.block_timestamp), kind: a.kind, usd });
    }
    cursor = r.data?.meta?.next_cursor ?? undefined;
    const oldest = events.map((e) => e.time.slice(0, 10)).sort()[0];
    if (!cursor) return { input: { state: "events", events, complete: true }, receipts: recs };
    if (oldest && oldest < from) break;
  }
  return { input: { state: "events", events, complete: false }, receipts: recs };
}

function stopReason(s: StoppedBy): string {
  return {
    complete: "all found", first_buy_found: "first buy found", reached_today: "read up to today", window_cap: `stopped after ${LIMITS.windowsPerToken} months to keep the cost down`,
    call_budget: "the analysis reached its request budget", none_found: `no trades in the first ${LIMITS.emptyWindowsToGiveUp} months read`,
    page_cap: `more than ${LIMITS.pagesPerWindow * 300} trades in a month; only the first ${LIMITS.pagesPerWindow * 300} were read`, no_prices: "no daily prices",
  }[s];
}

export interface TradesResult {
  list: Trade[];
  read: TradesRead;
  /** Where a later full read can carry on: the windows already read, and the next forward window. */
  resume: { startSec: number; nextFrom: number; windows: number; pageCapped: boolean };
}

export async function readTrades(
  cg: CoinGecko, wallet: string, stat: TokenStat, mode: "full" | "first_buy", startDay: string, today: string,
  budget: { used: { tradeCalls: number }; max: number }, keep: <T>(s: Sourced<T> | null) => Sourced<T> | null, onWindow: (n: number) => void,
  carryOn?: TradesResult,
): Promise<TradesResult> {
  const seen = new Map<string, Trade>();
  const recs: string[] = carryOn ? [...carryOn.read.receipts] : [];
  if (carryOn) for (const t of carryOn.list) seen.set(t.id, t);
  const count = () => { let b = 0, s = 0; for (const t of seen.values()) t.side === "buy" ? b++ : s++; return { buys: b, sells: s }; };
  const allFound = () => { const c = count(); return c.buys >= stat.buyCount && c.sells >= stat.sellCount; };
  // Windows are read oldest first, so once a window holds a buy, the earliest buy in it is the first buy.
  const done = () => allFound() || (mode === "first_buy" && count().buys > 0);
  const endSec = Date.parse(`${addDays(today, 1)}T00:00:00Z`) / 1000;
  let pageCapped = carryOn?.resume.pageCapped ?? false;

  const readWindow = async (from: number): Promise<"ok" | "budget"> => {
    let cursor: string | undefined;
    for (let p = 0; p < LIMITS.pagesPerWindow; p++) {
      if (budget.used.tradeCalls >= budget.max) return "budget";
      budget.used.tradeCalls++;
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

  const start = carryOn?.resume.startSec ?? Date.parse(`${startDay}T00:00:00Z`) / 1000;
  let windows = carryOn?.resume.windows ?? 0;
  let nextFrom = carryOn?.resume.nextFrom ?? start;
  let stoppedBy: StoppedBy = "reached_today";
  if (carryOn && done()) stoppedBy = allFound() ? "complete" : "first_buy_found";
  else {
    for (let from = nextFrom; from < endSec; from += WINDOW_SECONDS) {
      if (windows >= LIMITS.windowsPerToken) { stoppedBy = "window_cap"; break; }
      windows++;
      onWindow(windows);
      if ((await readWindow(from)) === "budget") { stoppedBy = "call_budget"; break; }
      nextFrom = from + WINDOW_SECONDS;
      if (done()) { stoppedBy = allFound() ? "complete" : "first_buy_found"; break; }
      if (windows >= LIMITS.emptyWindowsToGiveUp && seen.size === 0) { stoppedBy = "none_found"; break; }
    }
  }
  // Buys still missing: they may predate the first daily price. Look a little further back.
  // In first-buy mode this only runs when no buy was found at all. A carried-on read already
  // had its chance at this, so it is not repeated.
  if (!carryOn && stoppedBy !== "complete" && stoppedBy !== "call_budget" && stoppedBy !== "first_buy_found" && count().buys < stat.buyCount) {
    const before = stoppedBy;
    for (let k = 1; k <= LIMITS.windowsBefore; k++) {
      windows++;
      onWindow(windows);
      if ((await readWindow(start - k * WINDOW_SECONDS)) === "budget") { stoppedBy = "call_budget"; break; }
      if (done()) { stoppedBy = allFound() ? "complete" : "first_buy_found"; break; }
    }
    if (stoppedBy !== "complete" && stoppedBy !== "call_budget" && stoppedBy !== "first_buy_found") stoppedBy = before;
  }
  // A full read that found buys in the forward pass may still have earlier buys before
  // the start; the backward look above covers that. In first-buy mode, a buy found in
  // the backward look is earlier than anything forward, so the sorted list stays right.
  if (stoppedBy !== "complete" && stoppedBy !== "first_buy_found" && pageCapped) stoppedBy = "page_cap";
  const list = [...seen.values()].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  const found = count();
  return {
    list,
    read: { mode, expected: { buys: stat.buyCount, sells: stat.sellCount }, found, complete: found.buys >= stat.buyCount && found.sells >= stat.sellCount, windowsRead: windows, firstBuyDay: list.find((t) => t.side === "buy")?.day ?? null, lastTradeDay: list.at(-1)?.day ?? null, firstBuyPool: list.find((t) => t.side === "buy")?.pool ?? null, receipts: recs, startDay: carryOn?.read.startDay ?? startDay, stoppedBy },
    resume: { startSec: start, nextFrom, windows, pageCapped },
  };
}

/**
 * Largest stakes first. CoinGecko's default order is by realized profit, so a very active
 * wallet read up to the page cap would show only its winners; "most money put in" is the
 * fair sample (it offers no ascending order). Wallets under the cap are read whole either way.
 */
export const PNL_SORT = "total_buy_usd_desc";

/** The shareable lines: counts and ranges only, never the address or an exact amount. */
export function shareLines(a: Analysis): string[] {
  const h = a.headline;
  if (a.empty) return ["What did my meme coins really do for me?", "Nothing to look back on yet.", "Data by CoinGecko API · Wallet Hindsight"];
  const lines = ["What did my meme coins really do for me?", h.partial && h.walletWide.totalTokens !== null
    ? `Of my ${h.tokensRead.toLocaleString("en-US")} biggest positions (out of ${h.walletWide.totalTokens.toLocaleString("en-US")} tokens traded): ${h.tokensTraded} meme tokens, ${h.inProfit} ended in profit.`
    : `${h.tokensTraded} meme tokens traded, ${h.inProfit} ended in profit.`, h.partial ? `Overall on those: ${usdRange(h.totalUsd)}.` : `Overall: ${usdRange(h.totalUsd)}.`];
  const top = a.patterns.find((p) => p.visible > 0);
  if (top) lines.push(top.sentence.replace(" your ", " my "));
  if (a.totals) lines.push(a.totals.yoursUsd >= a.totals.solUsd ? "My biggest trades did better than the same money in SOL on the same days." : "The same money in SOL on the same days would have done better than my biggest trades.");
  lines.push("Data by CoinGecko API · Wallet Hindsight");
  return lines;
}
