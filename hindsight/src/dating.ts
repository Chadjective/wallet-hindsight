/**
 * Dated warning signs: what was visible on the day of the wallet's first purchase.
 *
 * The rule throughout: a sign is "visible" only when it is computed from data
 * dated BEFORE the purchase day (up to and including the day before). If such
 * data does not exist, the sign is "cant_check", never "visible". Facts known
 * only from today's data (top-10 share, mint or freeze authority, developer
 * share) are kept apart as "today" and never counted.
 */
import { addDays, daysBetween, parseEventDate } from "../../engine/src/dates.js";
import { windowReturn } from "../../engine/src/eventStudy.js";
import { firstDay, pctChange, type DailySeries } from "../../engine/src/series.js";
import type { Threshold } from "./signals.js";
import { upTo } from "./calc.js";

export type SignKey = "holders_falling" | "price_vs_sol" | "liquidity_pulled" | "avoid_event" | "avoid_page";
export type SignStatus = "visible" | "not_seen" | "cant_check";

export interface DatedSign {
  key: SignKey;
  label: string;
  status: SignStatus;
  /** Plain-words detail: the figure, the dates, or why it cannot be checked. */
  detail: string;
  value?: number | null;
  /** The last day of data used. Always before the purchase day when status is not cant_check. */
  dataUpTo?: string;
  receipts: string[];
}

/** How far back the dated signs look. */
export const LOOKBACK_DAYS = 30;
/** CoinGecko's liquidity events start on this day; nothing earlier can be checked. */
export const LIQUIDITY_EVENTS_FROM = "2026-06-24";

export const SIGN_LABELS: Record<SignKey, string> = {
  holders_falling: "Holder count falling",
  price_vs_sol: "Price already falling against SOL",
  liquidity_pulled: "Liquidity being pulled",
  avoid_event: "AVOID.NET recorded an event",
  avoid_page: "AVOID.NET page already existed",
};

/** Phrases for the repeated-signs summary: "<phrase> before 3 of your 5 biggest losses". */
export const SIGN_PHRASES: Record<SignKey, string> = {
  holders_falling: "Holder counts were already falling",
  price_vs_sol: "The price was already falling against SOL",
  liquidity_pulled: "More liquidity was being removed than added",
  avoid_event: "AVOID.NET had recorded a dated event in the month",
  avoid_page: "AVOID.NET already had a page on the token",
};

const pct = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(Math.abs(x) < 0.1 ? 1 : 0)}%`;

/** The last day whose data could be seen on the purchase day. */
export const seenBy = (purchaseDay: string) => addDays(purchaseDay, -1);

/** Holder count change over 14 days, ending the day before the purchase (Sentinel's holders_14d). */
export function holdersSign(holders: DailySeries | null, purchaseDay: string, t: Threshold | null, receipts: string[]): DatedSign {
  const base = { key: "holders_falling" as const, label: SIGN_LABELS.holders_falling, receipts };
  const asOf = seenBy(purchaseDay);
  const first = holders ? firstDay(holders) : undefined;
  if (!holders || !first) return { ...base, status: "cant_check", detail: "CoinGecko has no holder history for this token." };
  if (first > addDays(asOf, -14)) return { ...base, status: "cant_check", detail: `CoinGecko's holder history starts on ${first}, too late to measure the 14 days before this purchase.` };
  // Holder history is weekly, so allow up to 7 days between the wanted day and the nearest earlier point.
  const before = upTo(holders, asOf);
  const v = pctChange(before, asOf, 14, 7);
  if (v === null) return { ...base, status: "cant_check", detail: "Not enough holder counts in the weeks before this purchase." };
  const fired = t !== null && v <= t.threshold;
  return { ...base, value: v, dataUpTo: [...before.keys()].at(-1), status: fired ? "visible" : "not_seen", detail: `Holders changed ${pct(v)} over the 14 days before${t ? ` (sign fires at ${pct(t.threshold)} or lower)` : ""}.` };
}

/** Price against SOL over 14 days, ending the day before the purchase (Sentinel's price_vs_sol_14d). */
export function priceVsSolSign(price: DailySeries, sol: DailySeries, purchaseDay: string, t: Threshold | null, receipts: string[]): DatedSign {
  const base = { key: "price_vs_sol" as const, label: SIGN_LABELS.price_vs_sol, receipts };
  const asOf = seenBy(purchaseDay);
  const r = windowReturn(upTo(price, asOf), upTo(sol, asOf), addDays(asOf, -14), 14);
  if (r.abnormal === null) return { ...base, status: "cant_check", detail: "Not enough daily prices in the 14 days before this purchase (often a brand-new token)." };
  const fired = t !== null && r.abnormal <= t.threshold;
  return { ...base, value: r.abnormal, dataUpTo: r.to, status: fired ? "visible" : "not_seen", detail: `Price moved ${pct(r.abnormal)} against SOL over the 14 days before${t ? ` (sign fires at ${pct(t.threshold)} or lower)` : ""}.` };
}

export interface LiquidityEvent { time: string; kind: "add" | "remove"; usd: number }
export type LiquidityInput =
  | { state: "events"; events: LiquidityEvent[]; complete: boolean }
  | { state: "unsupported" }
  | { state: "no_pool" };

/**
 * Liquidity removed against added in the 30 days before the purchase, in the pool of the first buy.
 * No measured threshold exists (the study could not cover liquidity), so it counts only when more
 * was removed than added.
 */
export function liquiditySign(input: LiquidityInput, purchaseDay: string, receipts: string[]): DatedSign {
  const base = { key: "liquidity_pulled" as const, label: SIGN_LABELS.liquidity_pulled, receipts };
  const from = addDays(purchaseDay, -LOOKBACK_DAYS);
  if (from < LIQUIDITY_EVENTS_FROM) return { ...base, receipts: [], status: "cant_check", detail: `CoinGecko's liquidity events start on ${LIQUIDITY_EVENTS_FROM}; this purchase is too early to check.` };
  if (input.state === "no_pool") return { ...base, status: "cant_check", detail: "The pool of the first buy is not known." };
  if (input.state === "unsupported") return { ...base, status: "cant_check", detail: "CoinGecko does not track liquidity events for this pool's exchange." };
  const inWindow = input.events.filter((e) => e.time.slice(0, 10) >= from && e.time.slice(0, 10) < purchaseDay);
  const oldest = input.events.map((e) => e.time.slice(0, 10)).sort()[0];
  if (!input.complete && (!oldest || oldest > from)) return { ...base, status: "cant_check", detail: "Too many liquidity events in this pool to read back to the month before this purchase." };
  const removed = inWindow.filter((e) => e.kind === "remove").reduce((a, e) => a + e.usd, 0);
  const added = inWindow.filter((e) => e.kind === "add").reduce((a, e) => a + e.usd, 0);
  const fired = removed > added && removed > 0;
  const usd = (v: number) => `$${v >= 1000 ? Math.round(v).toLocaleString("en-US") : v.toFixed(2)}`;
  return { ...base, value: removed - added, dataUpTo: addDays(purchaseDay, -1), status: fired ? "visible" : "not_seen", detail: `${usd(removed)} removed and ${usd(added)} added in the ${LOOKBACK_DAYS} days before (no measured threshold; counted when more was removed than added).` };
}

export interface AvoidPageInput { slug: string; createdAt: string | null; timeline: { date?: string; event?: string; source_url?: string }[] }

/** An AVOID.NET timeline event with an exact date in the 30 days before the purchase. */
export function avoidEventSign(page: AvoidPageInput | null, purchaseDay: string, receipts: string[]): DatedSign & { events: { date: string; event: string; source_url?: string }[] } {
  const base = { key: "avoid_event" as const, label: SIGN_LABELS.avoid_event, receipts, events: [] as { date: string; event: string; source_url?: string }[] };
  if (!page) return { ...base, receipts: [], status: "not_seen", detail: "AVOID.NET has no page for this token." };
  const from = addDays(purchaseDay, -LOOKBACK_DAYS);
  const events = page.timeline
    .map((e) => ({ e, d: parseEventDate(e.date) }))
    .filter(({ d }) => d.precision === "day" && d.date! >= from && d.date! < purchaseDay)
    .map(({ e, d }) => ({ date: d.date!, event: String(e.event ?? ""), source_url: e.source_url || undefined }));
  const undated = page.timeline.filter((e) => { const d = parseEventDate(e.date); return d.precision !== "day" && d.date !== undefined && d.date < purchaseDay && d.date >= addDays(from, -31); }).length;
  if (events.length) return { ...base, events, status: "visible", detail: `${events.length} event${events.length > 1 ? "s" : ""} dated in the ${LOOKBACK_DAYS} days before.` };
  return { ...base, status: "not_seen", detail: `No exact-dated event in the ${LOOKBACK_DAYS} days before${undated ? ` (${undated} event${undated > 1 ? "s" : ""} dated only to the month or year are not counted)` : ""}.` };
}

/** Whether AVOID.NET's page was created before the purchase day. */
export function avoidPageSign(page: AvoidPageInput | null, purchaseDay: string, receipts: string[]): DatedSign {
  const base = { key: "avoid_page" as const, label: SIGN_LABELS.avoid_page, receipts };
  if (!page) return { ...base, receipts: [], status: "not_seen", detail: "AVOID.NET has no page for this token." };
  const created = page.createdAt?.slice(0, 10);
  if (!created || !/^\d{4}-\d{2}-\d{2}$/.test(created)) return { ...base, status: "cant_check", detail: "AVOID.NET does not give the page's creation date." };
  if (created < purchaseDay) return { ...base, status: "visible", dataUpTo: created, detail: `Page created on ${created}.` };
  return { ...base, status: "not_seen", detail: `Page created on ${created}, after this purchase.` };
}

/** Price against SOL from the purchase day to 7 and 30 days after, and to today. */
export function movesAfter(price: DailySeries, sol: DailySeries, purchaseDay: string, today: string) {
  const w = (days: number) => (days > 0 ? windowReturn(price, sol, purchaseDay, days, 3) : null);
  const toToday = daysBetween(purchaseDay, today);
  const pick = (r: ReturnType<typeof w>) => (r ? { token: r.token, sol: r.benchmark, vsSol: r.abnormal } : { token: null, sol: null, vsSol: null });
  return { d7: toToday >= 7 ? pick(w(7)) : null, d30: toToday >= 30 ? pick(w(30)) : null, today: pick(w(toToday)) };
}

export interface Pattern { key: SignKey; phrase: string; visible: number; checked: number; losses: number; sentence: string }

/** Repeated dated signs across losses. "today" facts are never part of this. */
export function patterns(losses: { signs: DatedSign[] }[], examined = losses.length): Pattern[] {
  const n = losses.length;
  // When some examined losses have no known purchase day, say which losses the count covers.
  const group = examined > n ? `the ${n} of your ${examined} biggest losses with a known purchase day` : `your ${n} biggest losses`;
  const over = (c: number) => (c === 1 ? "the 1 loss" : `the ${c} losses`);
  return (Object.keys(SIGN_PHRASES) as SignKey[]).map((key) => {
    const signs = losses.map((l) => l.signs.find((s) => s.key === key)).filter((s): s is DatedSign => !!s);
    const visible = signs.filter((s) => s.status === "visible").length;
    const checked = signs.filter((s) => s.status !== "cant_check").length;
    const sentence = checked === 0
      ? `${SIGN_LABELS[key]}: could not be checked for any of ${group}.`
      : checked === n
        ? `${SIGN_PHRASES[key]} before ${visible} of ${group}.`
        : `${SIGN_PHRASES[key]} before ${visible} of ${over(checked)} where it could be checked, among ${group}.`;
    return { key, phrase: SIGN_PHRASES[key], visible, checked, losses: n, sentence };
  }).sort((a, b) => b.visible - a.visible || b.checked - a.checked);
}
