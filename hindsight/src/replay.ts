/**
 * "What Sentinel would have told you": AVOID Sentinel's measured rules replayed day by
 * day over the time the wallet held a token, using only data up to each day.
 *
 * Nothing here fetches data. The rules are Sentinel's own (`evaluateSignals` from
 * signals.ts, thresholds from data/thresholds.json); the only thing added is that every
 * series is cut at the day being checked, so a later price, peak or holder count can
 * never make a rule fire earlier (no look-ahead).
 *
 * The what-if is deliberately simple: everything the wallet held at the end of the
 * warning day is sold at that day's daily close. Fees, slippage, price impact and any
 * partial sells (or buys) after that day are ignored. The amount held is estimated from
 * the wallet's trades, and only when every buy and sell CoinGecko counts was found.
 */
import { addDays } from "../../engine/src/dates.js";
import { valueOnOrBefore, type DailySeries } from "../../engine/src/series.js";
import { evaluateSignals, type Thresholds } from "./signals.js";
import { upTo, usd, type Trade } from "./calc.js";

/** The measured rules replayed (the ones with a threshold in data/thresholds.json). */
export const REPLAY_RULES = ["price_vs_sol_14d", "from_peak_so_far", "holders_14d"] as const;
export type ReplayRuleKey = (typeof REPLAY_RULES)[number];

/** A day counts as checked when at least one rule had a value. Below this share of held days, the position is "couldn't check". */
export const MIN_CHECKED_SHARE = 0.5;
/** Days back to look for a daily close when the warning day itself has none. */
export const CLOSE_GAP_DAYS = 2;

export interface RuleValue {
  key: ReplayRuleKey;
  label: string;
  value: number | null;
  threshold: number | null;
  direction: "below" | "above" | null;
  fired: boolean;
  note?: string;
}

/**
 * Sentinel's rules as they stood at the end of `day`: every series is cut at `day` first.
 * This is the only place the replay evaluates a rule, so the no-look-ahead guarantee lives here.
 */
export function rulesOn(day: string, price: DailySeries, sol: DailySeries, holders: DailySeries | null, thresholds: Thresholds | null): RuleValue[] {
  const res = evaluateSignals({ price: upTo(price, day), volume: null, sol: upTo(sol, day), holders: holders ? upTo(holders, day) : null, today: day }, thresholds);
  return REPLAY_RULES.map((key) => {
    const r = res.find((x) => x.key === key)!;
    return { key, label: r.label, value: r.value, threshold: r.threshold?.threshold ?? null, direction: r.threshold?.direction ?? null, fired: r.fired, note: r.note };
  });
}

/** Tokens held at the end of `day`, from the wallet's trades (buys minus sells, never below zero). */
export function heldAtEndOf(trades: Trade[], day: string): number {
  let held = 0;
  for (const t of [...trades].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0))) {
    if (t.day > day) break;
    held = Math.max(0, held + (t.side === "buy" ? t.tokenAmount : -t.tokenAmount));
  }
  return held;
}

export interface WhatIf {
  /** Tokens held at the end of the warning day (estimated from the trades). */
  heldTokens: number;
  closeDay: string;
  closeUsd: number;
  /** heldTokens x closeUsd. */
  saleUsd: number;
  /** USD spent on buys up to and including the warning day. */
  boughtUsd: number;
  /** USD received from sells up to and including the warning day. */
  soldUsd: number;
  /** soldUsd + saleUsd - boughtUsd. */
  resultUsd: number;
  /** CoinGecko's realized + unrealized result for the token. */
  actualUsd: number;
  /** resultUsd - actualUsd: above zero, the what-if came out ahead. */
  differenceUsd: number;
}

/**
 * The what-if arithmetic: sell everything held at the end of `day` at `close`, and make no
 * trade after that day. Result = sold so far + sale - bought so far, against CoinGecko's actual.
 */
export function whatIfSoldAt(trades: Trade[], day: string, close: { day: string; usd: number }, actualUsd: number): WhatIf {
  const upToDay = trades.filter((t) => t.day <= day);
  const boughtUsd = upToDay.filter((t) => t.side === "buy").reduce((a, t) => a + t.usd, 0);
  const soldUsd = upToDay.filter((t) => t.side === "sell").reduce((a, t) => a + t.usd, 0);
  const heldTokens = heldAtEndOf(trades, day);
  const saleUsd = heldTokens * close.usd;
  const resultUsd = soldUsd + saleUsd - boughtUsd;
  return { heldTokens, closeDay: close.day, closeUsd: close.usd, saleUsd, boughtUsd, soldUsd, resultUsd, actualUsd, differenceUsd: resultUsd - actualUsd };
}

export type ReplayStatus = "fired" | "no_warning" | "cant_check";
export type ReplayOutcome = "fell_further" | "rose" | "flat" | "no_later_price";

export interface ReplayInput {
  price: DailySeries;
  sol: DailySeries;
  holders: DailySeries | null;
  thresholds: Thresholds | null;
  /** The wallet's trades of this token that were found (any order). */
  trades: Trade[];
  /** Every buy and sell CoinGecko's profit and loss counts was found. */
  tradesComplete: boolean;
  /** CoinGecko says some of the token is still held (unrealized result, or in today's balances). */
  stillHeld: boolean;
  today: string;
  /** CoinGecko's realized + unrealized result. */
  actualUsd: number;
}

export interface ReplayResult {
  status: ReplayStatus;
  /** Plain words: why it couldn't be checked, or how much of the holding time was covered. */
  detail: string;
  window: { from: string; to: string; end: "today" | "last_sell" | "last_trade_found" } | null;
  daysHeld: number;
  daysChecked: number;
  /** Days on which each rule had a value. */
  ruleDays: Record<ReplayRuleKey, number>;
  fire: { day: string; fired: RuleValue[]; values: RuleValue[]; close: { day: string; usd: number } | null } | null;
  /** The price from the warning day's close to the end of the holding window. */
  after: { endDay: string; endClose: number; move: number } | null;
  outcome: ReplayOutcome | null;
  whatIf: WhatIf | null;
  whatIfNote: string;
}

const pct = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(Math.abs(x) < 0.1 ? 1 : 0)}%`;

/** Replay Sentinel's rules from the first buy to the last sell (or today), one day at a time. */
export function replayPosition(i: ReplayInput): ReplayResult {
  const ruleDays = { price_vs_sol_14d: 0, from_peak_so_far: 0, holders_14d: 0 } as Record<ReplayRuleKey, number>;
  const empty = (detail: string, window: ReplayResult["window"] = null): ReplayResult => ({
    status: "cant_check", detail, window, daysHeld: 0, daysChecked: 0, ruleDays, fire: null, after: null, outcome: null, whatIf: null,
    whatIfNote: "No warning day, so no what-if.",
  });
  const sorted = [...i.trades].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  const firstBuy = sorted.find((t) => t.side === "buy");
  if (!firstBuy) return empty("No buy of this token was found in the wallet's trades, so the time it was held is unknown.");
  if (!i.price.size) return empty("CoinGecko has no daily prices for this token.");
  const from = firstBuy.day;
  const lastTrade = sorted.at(-1)!.day;
  const end: NonNullable<ReplayResult["window"]>["end"] = i.stillHeld ? "today" : i.tradesComplete ? "last_sell" : "last_trade_found";
  const to = end === "today" ? i.today : lastTrade;
  const window = { from, to, end };
  if (to < from) return empty("The holding window is empty.", window);

  // Days held: with every trade found, only days that ended with tokens in the wallet.
  // Otherwise every day of the window (the amount cannot be followed).
  let daysHeld = 0, daysChecked = 0;
  let fire: ReplayResult["fire"] = null;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (i.tradesComplete && !i.stillHeld && heldAtEndOf(sorted, d) <= 0) continue;
    if (i.tradesComplete && i.stillHeld && d <= lastTrade && heldAtEndOf(sorted, d) <= 0) continue;
    daysHeld++;
    const values = rulesOn(d, i.price, i.sol, i.holders, i.thresholds);
    if (values.some((v) => v.value !== null)) daysChecked++;
    for (const v of values) if (v.value !== null) ruleDays[v.key]++;
    const fired = values.filter((v) => v.fired);
    if (fired.length) {
      const c = valueOnOrBefore(i.price, d, CLOSE_GAP_DAYS);
      fire = { day: d, fired, values, close: c ? { day: c.day, usd: c.value } : null };
      break;
    }
  }
  const coverage = `Sentinel's rules could be checked on ${daysChecked} of the ${daysHeld} day${daysHeld === 1 ? "" : "s"} held up to ${fire ? "the warning" : "the end"}.`;

  if (!fire) {
    if (daysHeld === 0) return { ...empty("No day ended with tokens in the wallet, by the trades found.", window) };
    if (daysChecked === 0 || daysChecked < daysHeld * MIN_CHECKED_SHARE) {
      return { ...empty(`Not enough daily data: ${coverage}`, window), daysHeld, daysChecked, ruleDays };
    }
    return { status: "no_warning", detail: `No rule fired while the wallet held it. ${coverage}`, window, daysHeld, daysChecked, ruleDays, fire: null, after: null, outcome: null, whatIf: null, whatIfNote: "No warning day, so no what-if." };
  }

  // What the price did after the warning, to the end of the holding window.
  let after: ReplayResult["after"] = null;
  let outcome: ReplayOutcome | null = null;
  const endP = valueOnOrBefore(i.price, to, 3);
  if (fire.close && endP && endP.day > fire.close.day) {
    after = { endDay: endP.day, endClose: endP.value, move: endP.value / fire.close.usd - 1 };
    outcome = after.move < 0 ? "fell_further" : after.move > 0 ? "rose" : "flat";
  } else outcome = "no_later_price";

  let whatIf: WhatIf | null = null;
  let whatIfNote: string;
  if (!fire.close) whatIfNote = "No daily close near the warning day, so the sale cannot be priced.";
  else if (!i.tradesComplete) whatIfNote = "The amount held that day can't be estimated: not every buy and sell CoinGecko counts was found in the trades.";
  else {
    const w = whatIfSoldAt(sorted, fire.day, fire.close, i.actualUsd);
    whatIf = w.heldTokens > 0 ? w : null;
    whatIfNote = whatIf
      ? `Sold ${fmtTokens(whatIf.heldTokens)} tokens at the ${fire.close.day} close of ${priceWords(fire.close.usd)}: ${usd(whatIf.saleUsd)}. With ${usd(whatIf.soldUsd)} from earlier sells and ${usd(whatIf.boughtUsd)} spent up to that day, the what-if result is ${signedUsd(whatIf.resultUsd)}, against ${signedUsd(whatIf.actualUsd)} actually (CoinGecko).`
      : "By the trades found, nothing was held at the end of that day.";
  }
  const named = fire.fired.map((v) => `${v.label} ${v.value === null ? "—" : pct(v.value)} (fires at ${v.threshold === null ? "—" : pct(v.threshold)} or lower)`).join("; ");
  return { status: "fired", detail: `First warning on ${fire.day}: ${named}. ${coverage}`, window, daysHeld, daysChecked, ruleDays, fire, after, outcome, whatIf, whatIfNote };
}

const signedUsd = (v: number) => (v > 0 ? "+" : "") + usd(v);
function fmtTokens(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return n.toFixed(n >= 1 ? 0 : 4);
}
function priceWords(v: number): string {
  if (v >= 1) return `$${v.toFixed(2)}`;
  const digits = Math.max(2, -Math.floor(Math.log10(v)) + 2);
  return "$" + v.toFixed(Math.min(digits, 12)).replace(/0+$/, "").replace(/\.$/, "");
}

export interface ReplaySummary {
  positions: number;
  losses: number;
  wins: number;
  fired: number;
  fellFurther: number;
  rose: number;
  flat: number;
  noLaterPrice: number;
  noWarning: number;
  cantCheck: number;
  /** Fired positions where the amount held could be estimated. */
  estimated: number;
  aheadCount: number;
  aheadUsd: number;
  behindCount: number;
  behindUsd: number;
  sentence: string;
  moneySentence: string | null;
}

const times = (n: number) => `${n} time${n === 1 ? "" : "s"}`;

/** Both sides, counted the same way: warnings before a further fall and warnings on tokens that went on to rise. */
export function replaySummary(rows: { side: "loss" | "win"; status: ReplayStatus; outcome: ReplayOutcome | null; whatIf: WhatIf | null }[]): ReplaySummary {
  const n = rows.length;
  const fired = rows.filter((r) => r.status === "fired");
  const fellFurther = fired.filter((r) => r.outcome === "fell_further").length;
  const rose = fired.filter((r) => r.outcome === "rose").length;
  const flat = fired.filter((r) => r.outcome === "flat").length;
  const noLaterPrice = fired.filter((r) => r.outcome === "no_later_price").length;
  const noWarning = rows.filter((r) => r.status === "no_warning").length;
  const cantCheck = rows.filter((r) => r.status === "cant_check").length;
  const est = fired.filter((r) => r.whatIf !== null);
  const ahead = est.filter((r) => r.whatIf!.differenceUsd > 0), behind = est.filter((r) => r.whatIf!.differenceUsd < 0);
  const losses = rows.filter((r) => r.side === "loss").length, wins = rows.filter((r) => r.side === "win").length;
  const group = `your ${n} biggest position${n === 1 ? "" : "s"} (${losses} biggest loss${losses === 1 ? "" : "es"}, ${wins} biggest win${wins === 1 ? "" : "s"})`;
  let sentence: string;
  if (!n) sentence = "There were no positions to replay.";
  else if (!fired.length) sentence = `On ${group}, Sentinel's rules would not have fired while the wallet held ${cantCheck ? "any of those that could be checked" : "any of them"}.`;
  else {
    const parts = [`${times(fellFurther)} before a further fall`, `${times(rose)} on tokens that went on to rise`];
    if (flat) parts.push(`${times(flat)} on tokens whose price ended where it was`);
    if (noLaterPrice) parts.push(`${times(noLaterPrice)} with no later price in the holding window`);
    sentence = `On ${group}, Sentinel's rules would have fired on ${fired.length}: ${parts.join(", ")}.`;
  }
  const rest: string[] = [];
  if (n && fired.length) rest.push(`${noWarning} had no warning while held`);
  if (cantCheck) rest.push(`${cantCheck} couldn't be checked (not enough daily data)`);
  if (rest.length) sentence += ` ${rest.join("; ").replace(/^./, (c) => c.toUpperCase())}.`;
  const sum = (xs: typeof est) => xs.reduce((a, r) => a + Math.abs(r.whatIf!.differenceUsd), 0);
  const moneySentence = est.length
    ? `Where the amount held could be estimated (${est.length} of ${fired.length}), selling everything at the warning day's close would have come out ahead on ${ahead.length} (${usd(sum(ahead))} in all) and behind on ${behind.length} (giving up ${usd(sum(behind))} in all).`
    : fired.length ? "The amount held on the warning day could not be estimated for any of them, so there is no dollar what-if." : null;
  return {
    positions: n, losses, wins, fired: fired.length, fellFurther, rose, flat, noLaterPrice, noWarning, cantCheck,
    estimated: est.length, aheadCount: ahead.length, aheadUsd: sum(ahead), behindCount: behind.length, behindUsd: sum(behind), sentence, moneySentence,
  };
}
