// Wallet Hindsight: the pure logic behind the trade detail screen (no DOM, no fetch),
// so it can be tested. It reads only the analysis already loaded in the browser and
// a token's daily prices; the wallet address is never needed here.

const DAY_MS = 86_400_000;
export const addDays = (d, n) => new Date(Date.parse(d + "T00:00:00Z") + n * DAY_MS).toISOString().slice(0, 10);
export const dayOfSec = (s) => new Date(s * 1000).toISOString().slice(0, 10);

/** Days of data shown before the first buy: the 30 days the dated signs look back over. */
export const BEFORE_DAYS = 30;
/** Days shown after the holding window ends (when it ends before today). */
export const AFTER_DAYS = 14;
/** A sign dated further back than this before the first buy is listed, not drawn. */
export const MAX_BEFORE_DAYS = 365;

/**
 * Daily closes from CoinGecko's on-chain OHLCV (`ohlcv_list` rows: [unix seconds, open, high, low, close, volume]),
 * oldest first, one point per day, positive prices only.
 */
export function closesFromOhlcv(list) {
  const byDay = new Map();
  for (const r of Array.isArray(list) ? list : []) {
    if (!Array.isArray(r) || r.length < 5) continue;
    const t = Number(r[0]), c = Number(r[4]);
    if (!Number.isFinite(t) || !Number.isFinite(c) || c <= 0) continue;
    byDay.set(dayOfSec(t), c);
  }
  return [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([day, close]) => ({ day, close }));
}

/** Plain words for when a dated sign could be seen. */
const MARK_TEXT = {
  holders_falling: "Holder count had been falling for 14 days",
  price_vs_sol: "Price had been falling against SOL for 14 days",
  liquidity_pulled: "More liquidity removed than added over 30 days",
  avoid_page: "AVOID.NET page created",
};

/**
 * Everything the detail screen shows for one token, from the analysis in memory.
 * Marks are only the dated signs that were visible on the day of the first purchase,
 * placed on the day their data ends (or, for AVOID.NET events and pages, their own date).
 */
export function tradeFacts(a, mint) {
  const row = a.tokens.find((t) => t.mint === mint) ?? null;
  const loss = a.losses.find((l) => l && l.mint === mint) ?? null;
  const position = a.positions.find((p) => p && p.mint === mint) ?? null;
  const holding = a.holdings.find((h) => h.mint === mint) ?? null;
  // "What Sentinel would have told you" (reports made before it existed have no `replay`).
  const sentinel = a.replay?.rows?.find((r) => r && r.mint === mint) ?? null;
  if (!row && !loss && !position && !sentinel) return null;
  const symbol = row?.symbol ?? loss?.symbol ?? position?.symbol ?? sentinel?.symbol ?? null;
  const name = row?.name ?? loss?.name ?? position?.name ?? sentinel?.name ?? null;
  const firstBuyDay = loss?.firstBuy?.day ?? position?.trades?.firstBuyDay ?? sentinel?.window?.from ?? null;
  const firstBuyPool = loss?.firstBuy?.pool ?? position?.trades?.firstBuyPool ?? null;
  const avgBuyPriceUsd = row?.avgBuyPriceUsd ?? loss?.pnl?.avgBuyPriceUsd ?? position?.pnl?.avgBuyPriceUsd ?? null;
  const unrealized = row ? row.unrealizedUsd : (loss?.pnl?.unrealizedUsd ?? position?.pnl?.unrealizedUsd ?? null);
  const stillHeld = !!holding || (unrealized !== null && unrealized !== undefined && unrealized !== 0);
  // The last trade is known only when every buy and sell was read (a full read for a position).
  // The replay's window ends at the last sell only when every trade was found too.
  const lastTradeDay = position?.trades?.complete ? position.trades.lastTradeDay ?? null : sentinel?.window?.end === "last_sell" ? sentinel.window.to : null;
  const marks = [];
  if (loss) {
    for (const s of loss.signs) {
      if (s.status !== "visible") continue;
      if (s.key === "avoid_event") {
        for (const e of loss.avoidEvents) marks.push({ key: s.key, day: e.date, label: "AVOID.NET recorded an event", detail: e.event, sourceUrl: e.source_url ?? null, receipts: s.receipts });
      } else if (s.dataUpTo) {
        marks.push({ key: s.key, day: s.dataUpTo, label: MARK_TEXT[s.key] ?? s.label, detail: s.detail, sourceUrl: null, receipts: s.receipts });
      }
    }
  }
  marks.sort((x, y) => (x.day < y.day ? -1 : x.day > y.day ? 1 : 0));
  marks.forEach((m, i) => (m.n = i + 1));
  return {
    mint, symbol, name, row, loss, position, holding, sentinel,
    firstBuyDay, firstBuyPool, lastTradeDay, stillHeld, avgBuyPriceUsd, marks,
    sentinelMark: sentinelMark(sentinel),
    signsChecked: !!loss?.firstBuy,
  };
}

/**
 * The first day Sentinel's rules fired while the wallet held the token, drawn apart from the
 * buy-day signs: those use data from before the first buy; this one is a later day in the holding window.
 */
export function sentinelMark(r) {
  if (!r || r.status !== "fired" || !r.fire) return null;
  return { day: r.fire.day, rules: r.fire.fired.map((v) => v.label), close: r.fire.close ?? null, receipts: [...(r.priceReceipts ?? []), ...(r.holderReceipts ?? [])] };
}

/**
 * The days the chart covers. With a known first buy: from 30 days before it (further back
 * to include a dated sign, up to a year) to 14 days after the last trade when the token was
 * sold out, otherwise to the latest price. Without one: the whole price history.
 */
export function chartWindow(points, facts) {
  if (!points.length) return null;
  const first = points[0].day, last = points.at(-1).day;
  let from = first, to = last, holdFrom = null, holdTo = null;
  if (facts.firstBuyDay) {
    holdFrom = facts.firstBuyDay;
    holdTo = !facts.stillHeld && facts.lastTradeDay ? facts.lastTradeDay : last;
    const floor = addDays(facts.firstBuyDay, -MAX_BEFORE_DAYS);
    const earliestMark = facts.marks.map((m) => m.day).filter((d) => d >= floor).sort()[0];
    from = addDays(facts.firstBuyDay, -BEFORE_DAYS);
    if (earliestMark && earliestMark < from) from = addDays(earliestMark, -3);
    if (from < first) from = first;
    to = holdTo < last ? (addDays(holdTo, AFTER_DAYS) < last ? addDays(holdTo, AFTER_DAYS) : last) : last;
  }
  const pts = points.filter((p) => p.day >= from && p.day <= to);
  if (!pts.length) return null;
  return {
    from: pts[0].day, to: pts.at(-1).day, points: pts,
    holdFrom, holdTo,
    shownMarks: facts.marks.filter((m) => m.day >= pts[0].day && m.day <= pts.at(-1).day),
    hiddenMarks: facts.marks.filter((m) => m.day < pts[0].day || m.day > pts.at(-1).day),
    sentinelShown: !!facts.sentinelMark && facts.sentinelMark.day >= pts[0].day && facts.sentinelMark.day <= pts.at(-1).day,
  };
}

/**
 * The y scale. Meme-token prices often move by 100x, so the scale is logarithmic (each
 * gridline 10x the one below) when the range is wider than 8x; otherwise linear.
 */
export function priceScale(values) {
  const v = values.filter((x) => Number.isFinite(x) && x > 0);
  if (!v.length) return null;
  let lo = Math.min(...v), hi = Math.max(...v);
  if (lo === hi) { lo *= 0.9; hi *= 1.1; }
  const log = hi / lo > 8;
  if (log) {
    const a = Math.floor(Math.log10(lo)), b = Math.ceil(Math.log10(hi));
    const ticks = [];
    for (let e = a; e <= b; e++) ticks.push(10 ** e);
    const span = b - a || 1;
    return { log, min: 10 ** a, max: 10 ** b, ticks: thin(ticks, 6), y: (x) => (Math.log10(x) - a) / span };
  }
  const step = niceStep((hi - lo) / 4);
  const min = Math.max(0, Math.floor(lo / step) * step), max = Math.ceil(hi / step) * step;
  const ticks = [];
  for (let t = min; t <= max + step / 2; t += step) ticks.push(+t.toPrecision(12));
  return { log, min, max, ticks, y: (x) => (x - min) / (max - min || 1) };
}
function niceStep(raw) {
  const e = 10 ** Math.floor(Math.log10(raw));
  const f = raw / e;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * e;
}
function thin(ticks, max) {
  if (ticks.length <= max) return ticks;
  const k = Math.ceil(ticks.length / max);
  return ticks.filter((_, i) => i % k === 0);
}

/** A price in plain dollars, readable for very small meme-token prices ($0.0000123). */
export function priceText(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (v >= 1000) return "$" + Math.round(v).toLocaleString("en-US");
  if (v >= 1) return "$" + v.toFixed(2);
  if (v === 0) return "$0";
  const digits = Math.max(2, -Math.floor(Math.log10(v)) + 2);
  return "$" + v.toFixed(Math.min(digits, 12)).replace(/0+$/, "").replace(/\.$/, "");
}
