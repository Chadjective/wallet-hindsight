import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CoinGecko } from "../../engine/src/coingecko.js";
import { AvoidClient } from "../../engine/src/avoid.js";
import { addDays } from "../../engine/src/dates.js";
import type { FetchLike } from "../../engine/src/http.js";
import { analyzeWallet, LIMITS, readTrades, shareLines } from "../src/analyze.js";
import { parseTokenStat } from "../src/calc.js";
import { loadThresholds } from "../src/signals.js";
import { sweepDiskCache, WALLET, DEMO_WALLET } from "../src/housekeeping.js";

const W = "Wa11et1111111111111111111111111111111111111";
const WIN = "Win1111111111111111111111111111111111111111";
const LOSER = "Lose111111111111111111111111111111111111111";
const SOL = "So11111111111111111111111111111111111111112";
const KEY = "SECRET-KEY-never-in-output";
const NOW = Date.parse("2024-05-20T12:00:00Z");
const day = (d: string) => Date.parse(`${d}T00:00:00Z`);

const trade = (id: string, ts: string, buy: boolean, token: string, amount: string, usd: string) => ({
  id, attributes: { block_timestamp: ts, pool_address: "Poo1", from_token_address: buy ? SOL : token, to_token_address: buy ? token : SOL, from_token_amount: buy ? "1" : amount, to_token_amount: buy ? amount : "1", volume_in_usd: usd },
});
const TRADES: Record<string, ReturnType<typeof trade>[]> = {
  // WIN: two buys in March, half sold in April.
  [WIN]: [trade("b1", "2024-03-05T10:00:00Z", true, WIN, "100", "100"), trade("b2", "2024-03-05T11:00:00Z", true, WIN, "100", "100"), trade("s1", "2024-04-10T10:00:00Z", false, WIN, "100", "200")],
  // LOSER: bought on 1 April after two weeks of falling price and holders.
  [LOSER]: [trade("lb", "2024-04-01T09:00:00Z", true, LOSER, "100", "100"), trade("ls", "2024-04-25T09:00:00Z", false, LOSER, "100", "20")],
};

/** A fake CoinGecko + AVOID.NET. */
function fakeFetch(calls: string[], seenHeaders: Record<string, string>[]): FetchLike {
  return async (url, init) => {
    calls.push(url);
    seenHeaders.push(init.headers);
    const u = new URL(url);
    const ok = (body: unknown) => ({ status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) });
    const notFound = { status: 404, headers: { get: () => null }, text: async () => "{}" };
    const p = u.pathname;
    if (p.endsWith(`/wallets/${W}/pnl`)) {
      return ok({ data: { attributes: { total_realized_pnl_usd: "65", total_unrealized_pnl_usd: "-20", total_tokens: 3, token_stats: [
        { address: SOL, symbol: "SOL", realized_pnl_usd: "0", unrealized_pnl_usd: null, total_buy_usd: "50", total_buy_count: 1, total_sell_count: 1 },
        { address: WIN, symbol: "WIN", name: "Winner", realized_pnl_usd: "145", unrealized_pnl_usd: "-20", average_buy_price_usd: "1", average_sell_price_usd: "2", total_buy_count: 2, total_sell_count: 1, total_buy_usd: "200", total_sell_usd: "200" },
        { address: LOSER, symbol: "LOSE", name: "Loser", realized_pnl_usd: "-80", unrealized_pnl_usd: null, average_buy_price_usd: "1", average_sell_price_usd: "0.2", total_buy_count: 1, total_sell_count: 1, total_buy_usd: "100", total_sell_usd: "20" },
      ] } } });
    }
    if (p.endsWith(`/wallets/${W}/balances`)) return ok({ data: { attributes: { balances: [{ address: SOL, symbol: "SOL", value_usd: "10" }, { address: WIN, symbol: "WIN", value_usd: "50" }] } } });
    if (p.endsWith("/coins/solana/market_chart")) {
      const pts: [number, number][] = [];
      for (let d = "2024-02-01"; d <= "2024-05-20"; d = addDays(d, 1)) pts.push([day(d), 100]);
      return ok({ prices: pts });
    }
    const tok = p.match(/\/tokens\/([^/]+)\/(info|ohlcv\/day|holders_chart)$/);
    if (tok) {
      const [, mint, what] = tok;
      if (what === "info") return ok({ data: { attributes: { coingecko_coin_id: null, holders: { distribution_percentage: { top_10: "61.5" } }, mint_authority: "no", freeze_authority: "yes" } } });
      if (what === "holders_chart") {
        if (mint !== LOSER) return notFound;
        return ok({ data: { attributes: { token_holders_list: [["2024-03-11T00:00:00.000Z", 1000], ["2024-03-18T00:00:00.000Z", 900], ["2024-03-25T00:00:00.000Z", 800], ["2024-04-01T00:00:00.000Z", 50]] } } });
      }
      const rows: number[][] = [];
      for (let d = "2024-03-01"; d <= "2024-05-20"; d = addDays(d, 1)) {
        const c = mint === WIN ? (d === "2024-04-10" ? 4 : d >= "2024-04-20" ? 0.5 : 1) : d < "2024-03-20" ? 1 : d < "2024-04-01" ? 0.5 : 0.1;
        rows.unshift([day(d) / 1000, c, c, c, c, 1000]);
      }
      return ok({ data: { attributes: { ohlcv_list: rows } } });
    }
    if (p.endsWith(`/wallets/${W}/trades`)) {
      const from = Number(u.searchParams.get("from")) * 1000, to = Number(u.searchParams.get("to")) * 1000;
      const list = (TRADES[u.searchParams.get("token") ?? ""] ?? []).filter((t) => { const ms = Date.parse(t.attributes.block_timestamp); return ms >= from && ms <= to + 999; });
      return ok({ data: list, meta: { next_cursor: null } });
    }
    if (p === "/api/v1/lookup") return ok(u.searchParams.get("address") === LOSER ? { matches: [{ slug: "loser-token" }], total: 1 } : { matches: [], total: 0 });
    if (p === "/api/v1/investigations/loser-token") {
      return ok({ investigation: { slug: "loser-token", trust_score: 12, created_at: "2024-03-20T08:00:00Z", timeline: [{ date: "2024-03-25", event: "Developer wallet sold half its tokens" }, { date: "2024-04-02", event: "After the purchase" }] } });
    }
    return notFound;
  };
}

function deps(calls: string[], headers: Record<string, string>[] = []) {
  const fetchImpl = fakeFetch(calls, headers);
  const retry = { retries: 0, baseDelayMs: 0 };
  const cg = new CoinGecko({ apiKey: KEY, fetchImpl, retry, now: () => NOW });
  return { cg, cgWallet: cg, avoid: new AvoidClient({ fetchImpl, retry }), thresholds: loadThresholds("data/thresholds.json"), now: () => NOW };
}

describe("analyzeWallet", () => {
  it("lists losers first with CoinGecko's figures, and dates the signs of a loss", async () => {
    const calls: string[] = [];
    const progress: string[] = [];
    const a = await analyzeWallet(W, { ...deps(calls), onProgress: (t) => progress.push(t) });
    expect(a.empty).toBe(false);
    expect(a.headline).toMatchObject({ tokensTraded: 2, inProfit: 1, inLoss: 1, realizedUsd: 65, unrealizedUsd: -20 });
    expect(a.tokens.map((t) => t.symbol)).toEqual(["LOSE", "WIN"]);
    expect(a.tokens[0]!.totalUsd).toBe(-80);
    // Largest stakes first, so a wallet over the page cap is not read winners-only.
    expect(calls.find((c) => c.includes("/pnl"))).toContain("sort=total_buy_usd_desc");

    const l = a.losses[0]!;
    expect(l.symbol).toBe("LOSE");
    expect(l.firstBuy!.day).toBe("2024-04-01");
    const st = Object.fromEntries(l.signs.map((s) => [s.key, s.status]));
    expect(st).toEqual({ holders_falling: "visible", price_vs_sol: "visible", liquidity_pulled: "cant_check", avoid_event: "visible", avoid_page: "visible" });
    // Every dated sign that is not cant_check used data from before the purchase day.
    for (const s of l.signs) if (s.status !== "cant_check" && s.dataUpTo) expect(s.dataUpTo < "2024-04-01").toBe(true);
    // The holder count on the purchase day itself (50) is not used: 800 vs 1000 is.
    expect(l.signs.find((s) => s.key === "holders_falling")!.value).toBeCloseTo(800 / 1000 - 1);
    expect(l.avoidEvents.map((e) => e.event)).toEqual(["Developer wallet sold half its tokens"]);
    // Today-only facts are kept apart and never in the patterns.
    expect(l.today.map((t) => t.key)).toEqual(["top10", "freeze_authority"]);
    expect(a.patterns.map((p) => p.key)).not.toContain("top10");
    expect(a.patterns[0]!.sentence).toMatch(/before 1 of your 1 biggest losses/);
    expect(l.after!.d7!.vsSol).toBeCloseTo(0); // flat at 0.1 after the purchase, SOL flat
    expect(l.trades!.mode).toBe("full"); // also one of the biggest positions, so read in full once
    expect(l.avoid).toMatchObject({ slug: "loser-token", trustScore: 12 });

    // Secondary: the same money in SOL.
    const p = a.positions.find((x) => x.symbol === "WIN")!;
    expect(p.trades).toMatchObject({ complete: true, found: { buys: 2, sells: 1 } });
    expect(p.sol!.yoursUsd).toBeCloseTo(250); // 200 sold + 100 left at 0.50
    expect(p.sol!.solUsd).toBeCloseTo(200); // 2 SOL; half sold at $100 = $100; 1 left at $100 = $100

    // Current holdings go to Sentinel; SOL is not a meme token.
    expect(a.holdings.map((h) => h.symbol)).toEqual(["WIN"]);
    expect(a.watchUrl).toBe(`https://avoid-sentinel-production.up.railway.app/#/watch?add=${WIN}`);

    // Every receipt a figure points to is in the list.
    const ids = new Set(a.receipts.map((r) => r.id));
    for (const id of [...a.headline.receipts, l.pnlReceipt, l.firstBuy!.receipt, ...l.signs.flatMap((s) => s.receipts), ...p.trades.receipts]) expect(ids.has(id)).toBe(true);
    expect(progress.length).toBeGreaterThan(2);
    for (const c of calls.filter((x) => x.includes("/trades"))) {
      const u = new URL(c);
      expect(Number(u.searchParams.get("to")) - Number(u.searchParams.get("from"))).toBeLessThan(30 * 86400);
    }
  });

  it("the share text has no address and no exact amounts; the key never appears in the result", async () => {
    const headers: Record<string, string>[] = [];
    const a = await analyzeWallet(W, deps([], headers));
    const text = a.share.lines.join("\n") + a.summaryText;
    expect(text).not.toContain(W);
    expect(text).not.toMatch(/\$\d+(\.\d+)?(?![KMB]?–|[KMB]? either|[KMB]?\.)/); // only ranges like $1K–$2K
    expect(text).toContain("Data by CoinGecko API");
    expect(a.share.lines.join(" ")).toMatch(/Overall: less than \$1K either way/);
    expect(JSON.stringify(a)).not.toContain(KEY);
    expect(headers.some((h) => h["x-cg-pro-api-key"] === KEY)).toBe(true); // sent as a header only
  });

  it("an empty wallet costs one request and says so", async () => {
    const calls: string[] = [];
    const a = await analyzeWallet("Empty1111111111111111111111111111111111111", deps(calls));
    expect(a.empty).toBe(true);
    expect(a.losses).toEqual([]);
    expect(a.share.lines.join(" ")).toMatch(/Nothing to look back on/);
    expect(calls.length).toBe(1);
  });

  it("replays Sentinel's rules over the biggest loss and the biggest win, with no extra trade reads", async () => {
    const calls: string[] = [];
    const a = await analyzeWallet(W, deps(calls));
    const r = a.replay!;
    expect(r.rows.map((x) => [x.symbol, x.side])).toEqual([["LOSE", "loss"], ["WIN", "win"]]);
    const lose = r.rows[0]!, win = r.rows[1]!;
    // LOSE: bought 1 April after the price fell from 1 to 0.1 (SOL flat): the price rule fires that day.
    expect(lose.status).toBe("fired");
    expect(lose.fire!.day).toBe("2024-04-01");
    expect(lose.fire!.fired.map((f) => f.key)).toContain("price_vs_sol_14d");
    expect(lose.whatIf).toMatchObject({ heldTokens: 100, saleUsd: 10, resultUsd: -90, actualUsd: -80, differenceUsd: -10 });
    expect(lose.window).toEqual({ from: "2024-04-01", to: "2024-04-25", end: "last_sell" });
    // WIN: price 1, a one-day spike to 4 on 10 April (half sold), then 0.5 from 20 April; still held.
    expect(win.fire!.day).toBe("2024-04-20");
    expect(win.whatIf).toMatchObject({ heldTokens: 100, saleUsd: 50, boughtUsd: 200, soldUsd: 200, resultUsd: 50, actualUsd: 125, differenceUsd: -75 });
    expect(win.window!.end).toBe("today");
    expect(r.summary).toMatchObject({ positions: 2, fired: 2, flat: 2, estimated: 2, behindCount: 2, behindUsd: 85 });
    // Both tokens' trades were already read in full for the SOL comparison: no extra trade requests.
    expect(a.cost.replay.tradeCalls).toBe(0);
    const ids = new Set(a.receipts.map((x) => x.id));
    for (const row of r.rows) for (const id of [...row.priceReceipts, ...row.holderReceipts, ...row.tradeReceipts, row.pnlReceipt]) expect(ids.has(id)).toBe(true);
  });

  it("a first-buy read carries on to a full read without reading a month twice", async () => {
    const calls: string[] = [];
    const { cg } = deps(calls);
    const stat = parseTokenStat({ address: WIN, symbol: "WIN", total_buy_count: 2, total_sell_count: 1 })!;
    const keep = <T,>(x: T) => x;
    const used = { tradeCalls: 0 };
    const first = await readTrades(cg, W, stat, "first_buy", "2024-03-01", "2024-05-20", { used, max: 50 }, keep, () => {});
    expect(first.read).toMatchObject({ stoppedBy: "first_buy_found", found: { buys: 2, sells: 0 }, complete: false });
    const full = await readTrades(cg, W, stat, "full", first.read.startDay, "2024-05-20", { used, max: 50 }, keep, () => {}, first);
    expect(full.read).toMatchObject({ stoppedBy: "complete", found: { buys: 2, sells: 1 }, complete: true, windowsRead: 2 });
    const froms = calls.filter((c) => c.includes("/trades")).map((c) => new URL(c).searchParams.get("from"));
    expect(new Set(froms).size).toBe(froms.length);
    expect(used.tradeCalls).toBe(2);
  });

  it("keeps the trade budget", () => {
    expect(LIMITS.tradeCalls).toBeGreaterThan(LIMITS.windowsPerToken);
  });
});

describe("housekeeping", () => {
  it("accepts Solana addresses only", () => {
    expect(WALLET.test("EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm")).toBe(true);
    expect(DEMO_WALLET).toBeNull(); // no example unless HINDSIGHT_DEMO_WALLET is set
    expect(WALLET.test("0xabc")).toBe(false);
    expect(WALLET.test("not a wallet; rm -rf")).toBe(false);
  });
  it("deletes cached responses older than 24 hours", () => {
    const dir = mkdtempSync(join(tmpdir(), "hs-"));
    mkdirSync(join(dir, "ab"));
    const old = join(dir, "ab", "old.json"), fresh = join(dir, "ab", "fresh.json");
    writeFileSync(old, "{}"); writeFileSync(fresh, "{}");
    const t = (Date.now() - 25 * 3600_000) / 1000;
    utimesSync(old, t, t);
    expect(sweepDiskCache(dir)).toBe(1);
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
  });
});

describe("shareLines on a partial read", () => {
  it("says the counts cover only the biggest positions read", async () => {
    const a = await analyzeWallet(W, deps([]));
    const partial = { ...a, headline: { ...a.headline, partial: true, tokensRead: 1500, walletWide: { ...a.headline.walletWide, totalTokens: 15269 } } };
    const lines = shareLines(partial);
    expect(lines[1]).toBe("Of my 1,500 biggest positions (out of 15,269 tokens traded): 2 meme tokens, 1 ended in profit.");
    expect(lines[2]).toMatch(/^Overall on those: /);
    expect(shareLines(a)[1]).toBe("2 meme tokens traded, 1 ended in profit.");
  });
});
