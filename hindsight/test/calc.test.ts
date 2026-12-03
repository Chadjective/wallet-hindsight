import { describe, expect, it } from "vitest";
import { compareWithSol, headline, isMemeCandidate, parseTokenStat, parseTrade, pickPositions, timing, timingText, upTo, usd, type Trade } from "../src/calc.js";

const series = (o: Record<string, number>) => new Map(Object.entries(o));
let n = 0;
const trade = (day: string, side: "buy" | "sell", tokenAmount: number, usdAmount: number, extra: Partial<Trade> = {}): Trade => ({
  id: `t${n++}`, time: `${day}T12:00:00Z`, day, side, tokenAmount, usd: usdAmount, anomalous: false, tx: "x", pool: null, receiptId: "r", ...extra,
});

describe("compareWithSol", () => {
  const sol = series({ "2024-01-01": 100, "2024-02-01": 200, "2024-03-01": 50 });

  it("buy and hold: both sides valued today", () => {
    const r = compareWithSol([trade("2024-01-01", "buy", 1000, 1000)], sol, { solNow: 150, tokenNow: 3 });
    expect(r.spentUsd).toBe(1000);
    expect(r.heldTokens).toBe(1000);
    expect(r.yoursUsd).toBe(3000); // 1000 tokens at $3
    expect(r.solUsd).toBeCloseTo(1500); // 10 SOL at $150
  });

  it("selling everything sells all the SOL on the same day", () => {
    const r = compareWithSol([trade("2024-01-01", "buy", 1000, 1000), trade("2024-02-01", "sell", 1000, 4000)], sol, { solNow: 999, tokenNow: 1 });
    expect(r.yoursUsd).toBe(4000);
    expect(r.solProceedsUsd).toBeCloseTo(2000); // 10 SOL at $200
    expect(r.solHeldUsd).toBe(0); // today's SOL price no longer matters
    expect(r.solUsd).toBeCloseTo(2000);
  });

  it("partial sells sell the same share of SOL", () => {
    const r = compareWithSol(
      [trade("2024-01-01", "buy", 1000, 1000), trade("2024-02-01", "sell", 400, 800), trade("2024-03-01", "sell", 300, 30)],
      sol,
      { solNow: 100, tokenNow: 0.5 },
    );
    // Yours: 800 + 30 + 300 tokens * 0.5 = 980
    expect(r.yoursUsd).toBeCloseTo(980);
    // SOL: 10 SOL; sell 40% (4 SOL) at 200 = 800; then 50% of remaining 6 (3 SOL) at 50 = 150; 3 SOL left at 100 = 300.
    expect(r.solProceedsUsd).toBeCloseTo(950);
    expect(r.solHeldUsd).toBeCloseTo(300);
    expect(r.solUsd).toBeCloseTo(1250);
  });

  it("only counts the part of a sale covered by buys (transferred-in tokens)", () => {
    const r = compareWithSol([trade("2024-01-01", "buy", 100, 100), trade("2024-02-01", "sell", 400, 800)], sol, { solNow: 100, tokenNow: 1 });
    expect(r.proceedsUsd).toBeCloseTo(200); // a quarter of the sale
    expect(r.unmatchedSellTokens).toBe(300);
    expect(r.solUsd).toBeCloseTo(200); // all 1 SOL sold at 200
    expect(r.heldTokens).toBe(0);
  });

  it("a sale before any buy is skipped on both sides", () => {
    const r = compareWithSol([trade("2024-01-01", "sell", 50, 50), trade("2024-02-01", "buy", 100, 200)], sol, { solNow: 100, tokenNow: 2 });
    expect(r.skipped.soldMoreThanBought).toBe(1);
    expect(r.proceedsUsd).toBe(0);
    expect(r.yoursUsd).toBe(200);
    expect(r.solUsd).toBeCloseTo(100);
  });

  it("leaves out anomalous trades and trades with no SOL price", () => {
    const r = compareWithSol([trade("2024-01-01", "buy", 1, 1, { anomalous: true }), trade("2023-01-01", "buy", 1, 1)], sol, { solNow: 1, tokenNow: 1 });
    expect(r.skipped).toMatchObject({ anomalous: 1, noSolPrice: 1 });
    expect(r.counted.buys).toBe(0);
  });

  it("cannot value unsold tokens without today's price", () => {
    const r = compareWithSol([trade("2024-01-01", "buy", 10, 10)], sol, { solNow: 1, tokenNow: null });
    expect(r.yoursUsd).toBeNull();
  });
});

describe("timing", () => {
  const price = series({ "2024-01-01": 5, "2024-01-02": 1, "2024-01-03": 4, "2024-01-04": 2, "2024-01-05": 0.4 });
  it("finds the highest daily price on or after the first buy", () => {
    const t = timing(price, "2024-01-02", 1.6, 1);
    expect(t.peak).toEqual({ day: "2024-01-03", priceUsd: 4 });
    expect(t.sellShareOfPeak).toBeCloseTo(0.4);
    expect(t.buyShareOfPeak).toBeCloseTo(0.25);
    expect(t.nowFromPeak).toBeCloseTo(-0.9);
    expect(timingText(t, true, true)).toBe("Sold on average at 40% of the later peak; held some through a fall of 90% from that peak.");
    expect(timingText(t, true, false)).toBe("Sold on average at 40% of the later peak; the price is now 90% below that peak.");
  });
  it("says so when there are no sales or no prices", () => {
    expect(timing(price, "2024-01-02", null, 1).sellShareOfPeak).toBeNull();
    expect(timingText(timing(new Map(), "2024-01-01", 1, 1), true, false)).toBe("—");
  });
  it("upTo keeps only past days", () => {
    expect([...upTo(price, "2024-01-02").keys()]).toEqual(["2024-01-01", "2024-01-02"]);
  });
});

describe("profit and loss", () => {
  const raw = (address: string, symbol: string, realized: string, unrealized: string | null, buyUsd: string, buyCount = 1) => ({
    address, symbol, name: symbol, realized_pnl_usd: realized, unrealized_pnl_usd: unrealized, total_buy_usd: buyUsd, total_sell_usd: "0", total_buy_count: buyCount, total_sell_count: 0,
  });
  const stats = [
    raw("So11111111111111111111111111111111111111112", "SOL", "-500", "-100", "9999"),
    raw("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "USDC", "1", null, "9999"),
    raw("MEMEa", "MEW", "300", null, "100"),
    raw("MEMEb", "$WIF", "-50", "20", "500"),
    raw("MEMEc", "DROP", "10", null, "0", 0),
  ].map((r) => parseTokenStat(r)!);

  it("leaves SOL and stablecoins out of the meme totals", () => {
    const h = headline(stats);
    expect(h.tokensTraded).toBe(3);
    expect(h.realizedUsd).toBe(260);
    expect(h.unrealizedUsd).toBe(20);
    expect(h.totalUsd).toBe(280);
    expect(h.inProfit).toBe(2);
    expect(h.inLoss).toBe(1);
    expect(h.excluded.map((x) => x.symbol)).toEqual(["SOL", "USDC"]);
  });
  it("picks positions by money put in, never airdrops", () => {
    expect(pickPositions(stats).map((t) => t.symbol)).toEqual(["$WIF", "MEW"]);
  });
  it("matches symbols with a leading $", () => {
    expect(isMemeCandidate({ address: "x", symbol: "$USDC" })).toBe(false);
  });
});

describe("parseTrade", () => {
  const T = "TOKEN";
  const a = (from: string, to: string) => ({ id: "1", attributes: { block_timestamp: "2024-03-29T10:00:00Z", tx_hash: "h", from_token_address: from, to_token_address: to, from_token_amount: "2", to_token_amount: "500", volume_in_usd: "300.5", is_anomalous: false } });
  it("reads the side from which token the wallet received", () => {
    expect(parseTrade(a("SOL", T), T, "r")).toMatchObject({ side: "buy", tokenAmount: 500, usd: 300.5, day: "2024-03-29" });
    expect(parseTrade(a(T, "SOL"), T, "r")).toMatchObject({ side: "sell", tokenAmount: 2 });
    expect(parseTrade(a("A", "B"), T, "r")).toBeNull();
  });
});

describe("usd", () => {
  it("formats in plain words", () => {
    expect(usd(2_690_000)).toBe("$2.69M");
    expect(usd(-222_400)).toBe("-$222K");
    expect(usd(1234)).toBe("$1.2K");
    expect(usd(null)).toBe("—");
  });
});
