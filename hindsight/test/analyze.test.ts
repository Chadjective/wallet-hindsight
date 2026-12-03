import { mkdtempSync, mkdirSync, writeFileSync, utimesSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CoinGecko } from "../../engine/src/coingecko.js";
import { AvoidClient } from "../../engine/src/avoid.js";
import type { FetchLike } from "../../engine/src/http.js";
import { analyzeWallet, LIMITS } from "../src/analyze.js";
import { sweepDiskCache, WALLET, DEMO_WALLET } from "../src/housekeeping.js";

const W = "Wa11et1111111111111111111111111111111111111";
const TOKEN = "Tok3n1111111111111111111111111111111111111";
const NOW = Date.parse("2024-04-20T12:00:00Z");
const day = (d: string) => Date.parse(`${d}T00:00:00Z`);

/** A fake CoinGecko + AVOID: one meme token bought twice in March and half sold in April. */
function fakeFetch(calls: string[]): FetchLike {
  return async (url) => {
    calls.push(url);
    const u = new URL(url);
    const ok = (body: unknown) => ({ status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) });
    const notFound = { status: 404, headers: { get: () => null }, text: async () => "{}" };
    if (u.pathname.endsWith(`/wallets/${W}/pnl`)) {
      return ok({ data: { attributes: { total_realized_pnl_usd: "150", total_unrealized_pnl_usd: "-20", total_tokens: 2, token_stats: [
        { address: "So11111111111111111111111111111111111111112", symbol: "SOL", realized_pnl_usd: "5", unrealized_pnl_usd: null, total_buy_usd: "50", total_buy_count: 1, total_sell_count: 1 },
        { address: TOKEN, symbol: "MEME", name: "Meme", realized_pnl_usd: "145", unrealized_pnl_usd: "-20", average_buy_price_usd: "1", average_sell_price_usd: "2", total_buy_count: 2, total_sell_count: 1, total_buy_usd: "200", total_sell_usd: "200", total_buy_token_amount: "200", total_sell_token_amount: "100" },
      ] } } });
    }
    if (u.pathname.endsWith("/coins/solana/market_chart")) return ok({ prices: [[day("2024-03-01"), 100], [day("2024-03-05"), 100], [day("2024-04-10"), 200], [day("2024-04-20"), 150]] });
    if (u.pathname.endsWith(`/tokens/${TOKEN}/info`)) return ok({ data: { attributes: { coingecko_coin_id: null } } });
    if (u.pathname.endsWith(`/tokens/${TOKEN}/ohlcv/day`)) {
      const row = (d: string, c: number) => [day(d) / 1000, c, c, c, c, 1000];
      return ok({ data: { attributes: { ohlcv_list: [row("2024-04-20", 0.5), row("2024-04-10", 4), row("2024-03-05", 1), row("2024-03-01", 1)] } } });
    }
    if (u.pathname.endsWith(`/wallets/${W}/trades`)) {
      const from = Number(u.searchParams.get("from")) * 1000, to = Number(u.searchParams.get("to")) * 1000;
      const all = [
        { id: "b1", attributes: { block_timestamp: "2024-03-05T10:00:00Z", from_token_address: "So11111111111111111111111111111111111111112", to_token_address: TOKEN, from_token_amount: "1", to_token_amount: "100", volume_in_usd: "100" } },
        { id: "b2", attributes: { block_timestamp: "2024-03-05T11:00:00Z", from_token_address: "So11111111111111111111111111111111111111112", to_token_address: TOKEN, from_token_amount: "1", to_token_amount: "100", volume_in_usd: "100" } },
        { id: "s1", attributes: { block_timestamp: "2024-04-10T10:00:00Z", from_token_address: TOKEN, to_token_address: "So11111111111111111111111111111111111111112", from_token_amount: "100", to_token_amount: "1", volume_in_usd: "200" } },
      ].filter((t) => { const ms = Date.parse(t.attributes.block_timestamp); return ms >= from && ms <= to + 999; });
      return ok({ data: all, meta: { next_cursor: null } });
    }
    if (u.pathname === "/api/v1/lookup") return ok({ matches: [{ slug: "meme-token" }], total: 1 });
    if (u.pathname === "/api/v1/investigations/meme-token") return ok({ investigation: { slug: "meme-token", entity_name: "Meme", trust_score: 22 } });
    return notFound;
  };
}

function deps(calls: string[]) {
  const fetchImpl = fakeFetch(calls);
  const retry = { retries: 0, baseDelayMs: 0 };
  const cg = new CoinGecko({ apiKey: "k", fetchImpl, retry, now: () => NOW });
  return { cg, cgWallet: cg, avoid: new AvoidClient({ fetchImpl, retry }), thresholds: null, now: () => NOW };
}

describe("analyzeWallet", () => {
  it("adds up the headline, compares with SOL, times the sale and finds the AVOID.NET page", async () => {
    const calls: string[] = [];
    const progress: string[] = [];
    const a = await analyzeWallet(W, { ...deps(calls), onProgress: (t) => progress.push(t) });
    expect(a.empty).toBe(false);
    expect(a.headline).toMatchObject({ tokensTraded: 1, inProfit: 1, realizedUsd: 145, unrealizedUsd: -20, totalUsd: 125 });
    expect(a.headline.excluded.map((x) => x.symbol)).toEqual(["SOL"]);

    const p = a.positions[0]!;
    expect(p.trades).toMatchObject({ complete: true, found: { buys: 2, sells: 1 }, firstBuyDay: "2024-03-05", stoppedBy: "complete" });
    // Yours: 200 from the sale + 100 tokens at $0.50 = 250.
    // SOL: $200 buys 2 SOL; half sold at 200 = 200; 1 SOL left at 150 = 150. Total 350.
    expect(p.sol!.yoursUsd).toBeCloseTo(250);
    expect(p.sol!.solUsd).toBeCloseTo(350);
    expect(a.totals).toMatchObject({ positionsCompared: 1, positionsAheadOfSol: 0 });
    expect(p.timing!.peak).toEqual({ day: "2024-04-10", priceUsd: 4 });
    expect(p.timing!.sellShareOfPeak).toBeCloseTo(0.5);
    expect(p.avoid).toMatchObject({ slug: "meme-token", trustScore: 22, url: "https://avoid.net/meme-token" });
    expect(p.sentinelUrl).toBe(`https://avoid-sentinel-production.up.railway.app/#/?mint=${TOKEN}`);

    // Every receipt a figure points to is in the receipts list.
    const ids = new Set(a.receipts.map((r) => r.id));
    for (const id of [...a.headline.receipts, p.pnlReceipt, ...p.priceReceipts, ...p.trades.receipts, p.avoid!.receipt]) expect(ids.has(id)).toBe(true);

    // Cost: 1 PnL page, 1 SOL chart, 1 token info, 1 OHLCV, and trade windows until the counts matched.
    expect(a.cost.coingeckoCalls).toBe(4 + a.cost.tradeCalls);
    expect(a.cost.tradeCalls).toBe(p.trades.windowsRead);
    expect(a.summaryText).toContain("Data provided by CoinGecko");
    expect(a.summaryText).toContain("$350");
    expect(progress.length).toBeGreaterThan(2);
    // Trade windows never exceed CoinGecko's 30-day limit.
    for (const c of calls.filter((u) => u.includes("/trades"))) {
      const u = new URL(c);
      expect(Number(u.searchParams.get("to")) - Number(u.searchParams.get("from"))).toBeLessThan(30 * 86400);
    }
  });

  it("an empty wallet costs one request and says so", async () => {
    const calls: string[] = [];
    const a = await analyzeWallet("Empty1111111111111111111111111111111111111", deps(calls));
    expect(a.empty).toBe(true);
    expect(a.positions).toEqual([]);
    expect(a.summaryText).toMatch(/no token trades/);
    expect(calls.length).toBe(1);
  });

  it("keeps the trade budget", () => {
    expect(LIMITS.tradeCalls).toBeGreaterThan(LIMITS.windowsPerToken);
  });
});

describe("housekeeping", () => {
  it("accepts Solana addresses only", () => {
    expect(WALLET.test(DEMO_WALLET)).toBe(true);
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
