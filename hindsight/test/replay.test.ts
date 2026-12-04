import { describe, expect, it } from "vitest";
import { addDays } from "../../engine/src/dates.js";
import { upTo, type Trade } from "../src/calc.js";
import { loadThresholds } from "../src/signals.js";
import { heldAtEndOf, replayPosition, replaySummary, rulesOn, whatIfSoldAt, type ReplayInput } from "../src/replay.js";

const T = loadThresholds("data/thresholds.json")!;
const START = "2026-07-01";
/** A daily series from `start`, one value per day. */
const daily = (start: string, values: number[]) => new Map(values.map((v, i) => [addDays(start, i), v] as [string, number]));
const flat = (n: number, v = 100) => daily(START, Array(n).fill(v));
let seq = 0;
const tr = (day: string, side: "buy" | "sell", tokenAmount: number, usd: number): Trade => ({ id: `t${seq++}`, time: `${day}T12:00:00Z`, day, side, tokenAmount, usd, anomalous: false, tx: "x", pool: null, receiptId: "r" });
const base = (over: Partial<ReplayInput>): ReplayInput => ({ price: flat(90, 1), sol: flat(90), holders: null, thresholds: T, trades: [], tradesComplete: true, stillHeld: false, today: addDays(START, 89), actualUsd: 0, ...over });

describe("no look-ahead", () => {
  it("a later, higher peak does not make 'from peak so far' fire earlier", () => {
    // Price 1 for 30 days, then a peak of 10, then back to 1. On day 10 the price is 90% below
    // the LATER peak, but at its peak so far.
    const price = daily(START, Array.from({ length: 60 }, (_, i) => (i === 40 ? 10 : 1)));
    const d = addDays(START, 10);
    const v = rulesOn(d, price, flat(60), null, T).find((r) => r.key === "from_peak_so_far")!;
    expect(v.value).toBeCloseTo(0);
    expect(v.fired).toBe(false);
  });

  it("every rule on every day equals the rule computed from data cut at that day", () => {
    const price = daily(START, Array.from({ length: 80 }, (_, i) => 1 + Math.sin(i / 5) * 0.8 + (i > 50 ? -1.5 : 0) + 2));
    const sol = daily(START, Array.from({ length: 80 }, (_, i) => 100 + i));
    const holders = daily(START, Array.from({ length: 80 }, (_, i) => 1000 - (i > 60 ? 300 : 0) + i));
    for (let i = 0; i < 80; i++) {
      const d = addDays(START, i);
      expect(rulesOn(d, price, sol, holders, T)).toEqual(rulesOn(d, upTo(price, d), upTo(sol, d), upTo(holders, d), T));
    }
  });

  it("a crash after the warning window cannot fire a rule before it happens", () => {
    // Flat, then the price halves on day 50 (2026-08-20). Bought on day 20, held to day 70.
    const price = daily(START, Array.from({ length: 90 }, (_, i) => (i < 50 ? 1 : 0.5)));
    const r = replayPosition(base({ price, trades: [tr(addDays(START, 20), "buy", 100, 100), tr(addDays(START, 70), "sell", 100, 50)], actualUsd: -50 }));
    expect(r.status).toBe("fired");
    expect(r.fire!.day).toBe(addDays(START, 50));
    expect(r.fire!.fired.map((f) => f.key)).toEqual(["price_vs_sol_14d"]);
    expect(r.fire!.fired[0]!.value).toBeCloseTo(-0.5);
  });

  it("holder counts after the day are not used", () => {
    const price = flat(90, 1);
    const holders = daily(START, Array.from({ length: 90 }, (_, i) => (i < 60 ? 1000 : 500)));
    const r = replayPosition(base({ price, holders, trades: [tr(addDays(START, 20), "buy", 100, 100)], stillHeld: true, today: addDays(START, 59) }));
    expect(r.status).toBe("no_warning");
    const r2 = replayPosition(base({ price, holders, trades: [tr(addDays(START, 20), "buy", 100, 100)], stillHeld: true, today: addDays(START, 89) }));
    expect(r2.fire!.day).toBe(addDays(START, 60));
    expect(r2.fire!.fired.map((f) => f.key)).toEqual(["holders_14d"]);
  });

  it("days when the wallet held nothing are skipped", () => {
    // Sold out on day 30, crash on day 45, bought again on day 60: the crash happened while not held.
    const price = daily(START, Array.from({ length: 90 }, (_, i) => (i < 45 ? 1 : 0.5)));
    const trades = [tr(addDays(START, 20), "buy", 100, 100), tr(addDays(START, 30), "sell", 100, 100), tr(addDays(START, 60), "buy", 100, 50), tr(addDays(START, 80), "sell", 100, 50)];
    const r = replayPosition(base({ price, trades }));
    expect(r.status).toBe("no_warning");
  });
});

describe("the what-if arithmetic", () => {
  it("sold so far + everything held sold at the day's close − bought so far, against the actual result", () => {
    const d = "2026-08-10";
    const trades = [tr("2026-08-01", "buy", 100, 100), tr("2026-08-05", "buy", 100, 50), tr("2026-08-07", "sell", 50, 200), tr("2026-08-20", "sell", 150, 30)];
    expect(heldAtEndOf(trades, d)).toBe(150);
    const w = whatIfSoldAt(trades, d, { day: d, usd: 2 }, 400);
    expect(w).toMatchObject({ heldTokens: 150, saleUsd: 300, boughtUsd: 150, soldUsd: 200, resultUsd: 350, actualUsd: 400, differenceUsd: -50 });
  });

  it("trades on the warning day count before the close; later trades do not", () => {
    const trades = [tr("2026-08-01", "buy", 100, 100), tr("2026-08-10", "sell", 40, 80), tr("2026-08-11", "sell", 60, 6)];
    const w = whatIfSoldAt(trades, "2026-08-10", { day: "2026-08-10", usd: 1.5 }, -14);
    expect(w.heldTokens).toBe(60);
    expect(w.resultUsd).toBeCloseTo(80 + 90 - 100);
    expect(w.differenceUsd).toBeCloseTo(70 - -14);
  });

  it("a fired replay carries the what-if, priced at the warning day's close", () => {
    const price = daily(START, Array.from({ length: 90 }, (_, i) => (i < 50 ? 1 : i < 60 ? 0.5 : 0.1)));
    const r = replayPosition(base({ price, trades: [tr(addDays(START, 20), "buy", 100, 100), tr(addDays(START, 70), "sell", 100, 10)], actualUsd: -90 }));
    expect(r.fire!.close).toEqual({ day: addDays(START, 50), usd: 0.5 });
    expect(r.whatIf).toMatchObject({ heldTokens: 100, saleUsd: 50, resultUsd: -50, differenceUsd: 40 });
    expect(r.outcome).toBe("fell_further");
    expect(r.after!.move).toBeCloseTo(0.1 / 0.5 - 1);
    expect(r.window).toEqual({ from: addDays(START, 20), to: addDays(START, 70), end: "last_sell" });
  });

  it("says the amount can't be estimated when not every trade was found", () => {
    const price = daily(START, Array.from({ length: 90 }, (_, i) => (i < 50 ? 1 : 0.5)));
    const r = replayPosition(base({ price, tradesComplete: false, trades: [tr(addDays(START, 20), "buy", 100, 100), tr(addDays(START, 70), "sell", 10, 5)] }));
    expect(r.status).toBe("fired");
    expect(r.whatIf).toBeNull();
    expect(r.whatIfNote).toMatch(/can't be estimated/);
    expect(r.window!.end).toBe("last_trade_found");
  });
});

describe("couldn't check", () => {
  it("no buy found", () => {
    const r = replayPosition(base({ trades: [] }));
    expect(r.status).toBe("cant_check");
    expect(r.fire).toBeNull();
  });
  it("no daily prices", () => {
    expect(replayPosition(base({ price: new Map(), trades: [tr(START, "buy", 1, 1)] })).status).toBe("cant_check");
  });
  it("prices that start after most of the holding time are not enough", () => {
    // Bought on day 0, prices only from day 70: fewer than half the held days can be checked.
    const price = daily(addDays(START, 70), Array(20).fill(1));
    const r = replayPosition(base({ price, sol: flat(90), trades: [tr(START, "buy", 1, 1)], stillHeld: true }));
    expect(r.status).toBe("cant_check");
    expect(r.detail).toMatch(/Not enough daily data/);
    expect(r.daysChecked).toBeLessThan(r.daysHeld / 2);
  });
});

describe("the summary counts both sides", () => {
  const w = (d: number) => ({ heldTokens: 1, closeDay: "", closeUsd: 1, saleUsd: 1, boughtUsd: 1, soldUsd: 0, resultUsd: 0, actualUsd: 0, differenceUsd: d });
  it("falls and rises, money ahead and behind, no warning and couldn't check", () => {
    const s = replaySummary([
      { side: "loss", status: "fired", outcome: "fell_further", whatIf: w(100) },
      { side: "loss", status: "fired", outcome: "fell_further", whatIf: null },
      { side: "loss", status: "no_warning", outcome: null, whatIf: null },
      { side: "win", status: "fired", outcome: "rose", whatIf: w(-300) },
      { side: "win", status: "fired", outcome: "fell_further", whatIf: w(50) },
      { side: "win", status: "cant_check", outcome: null, whatIf: null },
    ]);
    expect(s).toMatchObject({ positions: 6, losses: 3, wins: 3, fired: 4, fellFurther: 3, rose: 1, noWarning: 1, cantCheck: 1, estimated: 3, aheadCount: 2, aheadUsd: 150, behindCount: 1, behindUsd: 300 });
    expect(s.sentence).toBe("On your 6 biggest positions (3 biggest losses, 3 biggest wins), Sentinel's rules would have fired on 4: 3 times before a further fall, 1 time on tokens that went on to rise. 1 had no warning while held; 1 couldn't be checked (not enough daily data).");
    expect(s.moneySentence).toBe("Where the amount held could be estimated (3 of 4), selling everything at the warning day's close would have come out ahead on 2 ($150 in all) and behind on 1 (giving up $300 in all).");
    expect(s.sentence).not.toMatch(/should/);
  });
  it("no warning at all", () => {
    const s = replaySummary([{ side: "loss", status: "no_warning", outcome: null, whatIf: null }, { side: "win", status: "cant_check", outcome: null, whatIf: null }]);
    expect(s.fired).toBe(0);
    expect(s.sentence).toBe("On your 2 biggest positions (1 biggest loss, 1 biggest win), Sentinel's rules would not have fired while the wallet held any of those that could be checked. 1 couldn't be checked (not enough daily data).");
    expect(s.moneySentence).toBeNull();
  });
});
