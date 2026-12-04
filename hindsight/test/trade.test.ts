import { describe, expect, it } from "vitest";
import { tradeFacts, chartWindow, closesFromOhlcv, priceScale, priceText, addDays } from "../web/trade.js";

const MINT = "Mint111111111111111111111111111111111111111";
const sign = (key: string, status: string, dataUpTo?: string) => ({ key, label: key, status, detail: `${key} detail`, dataUpTo, receipts: ["r-" + key] });

function analysis(over: Record<string, unknown> = {}) {
  return {
    tokens: [{ mint: MINT, symbol: "MEME", name: "Meme", realizedUsd: -80, unrealizedUsd: null, totalUsd: -80, buyUsd: 100, avgBuyPriceUsd: 0.5, buyCount: 1, sellCount: 1, receipt: "pnl" }],
    losses: [{
      mint: MINT, symbol: "MEME", name: "Meme", pnl: { avgBuyPriceUsd: 0.5, unrealizedUsd: null, sellCount: 1 },
      firstBuy: { day: "2024-04-01", pool: "Poo1", usd: 100, receipt: "t1" },
      signs: [sign("holders_falling", "visible", "2024-03-31"), sign("price_vs_sol", "not_seen", "2024-03-31"), sign("liquidity_pulled", "cant_check"), sign("avoid_event", "visible"), sign("avoid_page", "visible", "2024-01-10")],
      avoidEvents: [{ date: "2024-03-20", event: "Team wallet moved tokens", source_url: "https://example.com/a" }],
    }],
    positions: [],
    holdings: [],
    ...over,
  };
}

describe("trade detail facts", () => {
  it("marks only visible dated signs, at their dates, oldest first", () => {
    const f = tradeFacts(analysis(), MINT)!;
    expect(f.marks.map((m: any) => [m.n, m.key, m.day])).toEqual([
      [1, "avoid_page", "2024-01-10"],
      [2, "avoid_event", "2024-03-20"],
      [3, "holders_falling", "2024-03-31"],
    ]);
    expect(f.marks.every((m: any) => m.day < "2024-04-01")).toBe(true);
    expect(f.avgBuyPriceUsd).toBe(0.5);
    expect(f.firstBuyDay).toBe("2024-04-01");
    expect(f.firstBuyPool).toBe("Poo1");
    expect(f.stillHeld).toBe(false);
  });

  it("returns null for a token that is not in the report, and has no marks without a loss", () => {
    expect(tradeFacts(analysis(), "Other1111111111111111111111111111111111111")).toBeNull();
    const f = tradeFacts(analysis({ losses: [] }), MINT)!;
    expect(f.marks).toEqual([]);
    expect(f.signsChecked).toBe(false);
    expect(f.firstBuyDay).toBeNull();
  });

  it("uses a position's last trade only when every trade was read", () => {
    const pos = (complete: boolean) => ({ mint: MINT, symbol: "MEME", pnl: { avgBuyPriceUsd: 0.5, unrealizedUsd: 0 }, trades: { complete, firstBuyDay: "2024-04-01", lastTradeDay: "2024-05-01", firstBuyPool: "P2" } });
    expect(tradeFacts(analysis({ losses: [], positions: [pos(true)] }), MINT)!.lastTradeDay).toBe("2024-05-01");
    expect(tradeFacts(analysis({ losses: [], positions: [pos(false)] }), MINT)!.lastTradeDay).toBeNull();
  });
});

describe("chart window", () => {
  const days = (from: string, n: number, f: (i: number) => number = () => 1) => Array.from({ length: n }, (_, i) => ({ day: addDays(from, i), close: f(i) }));

  it("reads closes from OHLCV rows, one per day, oldest first, dropping bad prices", () => {
    const t = (d: string) => Date.parse(`${d}T00:00:00Z`) / 1000;
    const pts = closesFromOhlcv([[t("2024-01-02"), 1, 1, 1, 2, 9], [t("2024-01-01"), 1, 1, 1, 1, 9], [t("2024-01-03"), 1, 1, 1, 0, 9], ["x"]]);
    expect(pts).toEqual([{ day: "2024-01-01", close: 1 }, { day: "2024-01-02", close: 2 }]);
  });

  it("covers 30 days before the first buy, reaches back for an earlier dated sign, and runs to the end while held", () => {
    const f = tradeFacts(analysis(), MINT)!;
    const w = chartWindow(days("2023-06-01", 500), { ...f, stillHeld: true })!;
    expect(w.from).toBe(addDays("2024-01-10", -3));
    expect(w.to).toBe(addDays("2023-06-01", 499));
    expect(w.holdFrom).toBe("2024-04-01");
    expect(w.shownMarks.length).toBe(3);
    expect(w.hiddenMarks.length).toBe(0);
  });

  it("ends 14 days after the last trade when the token was sold out", () => {
    const base = tradeFacts(analysis({ losses: [] }), MINT)!;
    const w = chartWindow(days("2024-01-01", 300), { ...base, firstBuyDay: "2024-04-01", lastTradeDay: "2024-05-01", stillHeld: false })!;
    expect(w.from).toBe("2024-03-02");
    expect(w.to).toBe("2024-05-15");
    expect(w.holdTo).toBe("2024-05-01");
  });

  it("shows the whole history when the first buy is unknown, and lists marks outside the data", () => {
    const base = tradeFacts(analysis({ losses: [] }), MINT)!;
    const w = chartWindow(days("2024-01-01", 10), base)!;
    expect([w.from, w.to, w.holdFrom]).toEqual(["2024-01-01", "2024-01-10", null]);
    const f = tradeFacts(analysis(), MINT)!;
    const late = chartWindow(days("2024-03-25", 30), f)!;
    expect(late.from).toBe("2024-03-25");
    expect(late.hiddenMarks.map((m: any) => m.key)).toEqual(["avoid_page", "avoid_event"]);
  });
});

describe("price scale and text", () => {
  it("is logarithmic for wide ranges and linear otherwise", () => {
    const log = priceScale([0.0001, 0.5])!;
    expect(log.log).toBe(true);
    expect(log.min).toBeLessThanOrEqual(0.0001);
    expect(log.max).toBeGreaterThanOrEqual(0.5);
    expect(log.y(log.min)).toBe(0);
    expect(log.y(log.max)).toBe(1);
    const lin = priceScale([1, 2])!;
    expect(lin.log).toBe(false);
    expect(lin.y(lin.min)).toBe(0);
    expect(priceScale([])).toBeNull();
  });
  it("writes tiny prices readably", () => {
    expect(priceText(0.0000123)).toBe("$0.0000123");
    expect(priceText(0.223)).toBe("$0.223");
    expect(priceText(12.5)).toBe("$12.50");
    expect(priceText(null)).toBe("—");
  });
});

describe("Sentinel's first warning on the trade chart", () => {
  const replayRow = (over: Record<string, unknown> = {}) => ({
    mint: MINT, symbol: "MEME", name: "Meme", side: "loss", status: "fired",
    window: { from: "2024-04-01", to: "2024-04-25", end: "last_sell" },
    fire: { day: "2024-04-10", fired: [{ key: "price_vs_sol_14d", label: "Price move against SOL over 14 days", value: -0.5 }], values: [], close: { day: "2024-04-10", usd: 0.2 } },
    priceReceipts: ["p"], holderReceipts: ["h"], tradeReceipts: ["t"], notes: [], ...over,
  });
  it("is kept apart from the buy-day signs, on the warning day", () => {
    const f = tradeFacts(analysis({ replay: { rows: [replayRow()] } }), MINT)!;
    expect(f.sentinelMark).toMatchObject({ day: "2024-04-10", rules: ["Price move against SOL over 14 days"], receipts: ["p", "h"] });
    expect(f.marks.some((m: any) => m.day === "2024-04-10")).toBe(false);
    const pts = Array.from({ length: 60 }, (_, i) => ({ day: addDays("2024-03-01", i), close: 1 }));
    expect(chartWindow(pts, f)!.sentinelShown).toBe(true);
    // The replay's last sell (every trade found) ends the holding window when the position does not say.
    expect(f.lastTradeDay).toBe("2024-04-25");
  });
  it("no mark without a warning, and old reports without a replay still work", () => {
    expect(tradeFacts(analysis({ replay: { rows: [replayRow({ status: "no_warning", fire: null })] } }), MINT)!.sentinelMark).toBeNull();
    const f = tradeFacts(analysis(), MINT)!;
    expect(f.sentinel).toBeNull();
    expect(chartWindow([{ day: "2024-04-01", close: 1 }, { day: "2024-04-02", close: 1 }], f)!.sentinelShown).toBe(false);
  });
});
