import { describe, expect, it } from "vitest";
import { addDays } from "../../engine/src/dates.js";
import { avoidEventSign, avoidPageSign, holdersSign, liquiditySign, movesAfter, patterns, priceVsSolSign, seenBy, type DatedSign } from "../src/dating.js";
import { usdRange } from "../src/calc.js";

const T_HOLD = { label: "", threshold: -0.0087, direction: "below" as const, hitRate: 0.45, falseAlarmRate: 0.17, cases: { collapsed: 1, control: 1 } };
const T_PRICE = { ...T_HOLD, threshold: -0.1664, hitRate: 0.63, falseAlarmRate: 0.28 };

/** A daily series from `start`, one value per day. */
function daily(start: string, values: number[]): Map<string, number> {
  return new Map(values.map((v, i) => [addDays(start, i), v]));
}

const BUY = "2026-08-20";

describe("signs use only data from before the purchase day", () => {
  it("seenBy is the day before", () => {
    expect(seenBy(BUY)).toBe("2026-08-19");
  });

  it("price against SOL ignores a crash on and after the purchase day", () => {
    // Flat until the day before the purchase, then the token falls 90%.
    const price = daily("2026-07-01", Array.from({ length: 60 }, (_, i) => (addDays("2026-07-01", i) < BUY ? 1 : 0.1)));
    const sol = daily("2026-07-01", Array(60).fill(100));
    const s = priceVsSolSign(price, sol, BUY, T_PRICE, ["r"]);
    expect(s.status).toBe("not_seen");
    expect(s.value).toBeCloseTo(0);
    expect(s.dataUpTo! < BUY).toBe(true);
  });

  it("price against SOL fires when the fall came in the 14 days before", () => {
    const price = daily("2026-07-01", Array.from({ length: 60 }, (_, i) => (i < 40 ? 1 : 0.5)));
    const sol = daily("2026-07-01", Array(60).fill(100));
    const s = priceVsSolSign(price, sol, BUY, T_PRICE, ["r"]);
    expect(s.status).toBe("visible");
    expect(s.value).toBeCloseTo(-0.5);
  });

  it("a brand-new token cannot be checked, never 'visible'", () => {
    const price = daily("2026-08-18", [1, 0.1, 0.05, 0.01]);
    const sol = daily("2026-07-01", Array(60).fill(100));
    expect(priceVsSolSign(price, sol, BUY, T_PRICE, ["r"]).status).toBe("cant_check");
  });

  it("holder history that starts after the purchase cannot be checked", () => {
    const holders = daily("2026-09-01", [500, 400, 300]);
    const s = holdersSign(holders, BUY, T_HOLD, ["r"]);
    expect(s.status).toBe("cant_check");
    expect(s.detail).toMatch(/starts on 2026-09-01/);
  });

  it("holder counts falling over the 14 days before fire, using weekly points", () => {
    const holders = new Map([["2026-07-29", 1000], ["2026-08-05", 980], ["2026-08-12", 950], ["2026-08-19", 900], ["2026-08-26", 100]]);
    const s = holdersSign(holders, BUY, T_HOLD, ["r"]);
    expect(s.status).toBe("visible");
    expect(s.value).toBeCloseTo(900 / 980 - 1);
    expect(s.dataUpTo).toBe("2026-08-19");
  });

  it("no thresholds means a figure but never a fired sign", () => {
    const holders = new Map([["2026-08-05", 1000], ["2026-08-19", 500]]);
    expect(holdersSign(holders, BUY, null, []).status).toBe("not_seen");
  });
});

describe("liquidity", () => {
  const ev = (day: string, kind: "add" | "remove", usd: number) => ({ time: `${day}T10:00:00Z`, kind, usd });
  it("purchases before the event data starts cannot be checked", () => {
    expect(liquiditySign({ state: "events", events: [], complete: true }, "2026-07-10", ["r"]).status).toBe("cant_check");
  });
  it("counts only events in the 30 days before the purchase day", () => {
    const events = [ev("2026-08-01", "add", 100), ev("2026-08-10", "remove", 50), ev(BUY, "remove", 10_000), ev("2026-06-30", "remove", 10_000)];
    expect(liquiditySign({ state: "events", events, complete: true }, BUY, ["r"]).status).toBe("not_seen");
    const pulled = [ev("2026-08-01", "add", 100), ev("2026-08-10", "remove", 500)];
    expect(liquiditySign({ state: "events", events: pulled, complete: true }, BUY, ["r"]).status).toBe("visible");
  });
  it("unsupported exchanges and unread history are 'cant_check'", () => {
    expect(liquiditySign({ state: "unsupported" }, BUY, []).status).toBe("cant_check");
    expect(liquiditySign({ state: "events", events: [ev("2026-08-18", "remove", 5)], complete: false }, BUY, []).status).toBe("cant_check");
  });
});

describe("AVOID.NET", () => {
  const page = (createdAt: string | null, timeline: { date: string; event: string }[]) => ({ slug: "x", createdAt, timeline });
  it("counts only exact-dated events in the 30 days before", () => {
    const s = avoidEventSign(page(null, [
      { date: "2026-08-10", event: "dev wallet sold" },
      { date: BUY, event: "same day: not before" },
      { date: "2026-08", event: "month only: not exact" },
      { date: "2026-06-01", event: "too early" },
    ]), BUY, ["r"]);
    expect(s.status).toBe("visible");
    expect(s.events.map((e) => e.event)).toEqual(["dev wallet sold"]);
  });
  it("a page created after the purchase is not counted", () => {
    expect(avoidPageSign(page("2026-08-21T00:00:00Z", []), BUY, ["r"]).status).toBe("not_seen");
    expect(avoidPageSign(page("2026-08-19T23:00:00Z", []), BUY, ["r"]).status).toBe("visible");
    expect(avoidPageSign(page(null, []), BUY, ["r"]).status).toBe("cant_check");
    expect(avoidPageSign(null, BUY, []).status).toBe("not_seen");
  });
});

describe("after the purchase", () => {
  it("measures the price against SOL 7 and 30 days later and to today", () => {
    const price = daily(BUY, Array.from({ length: 40 }, (_, i) => (i < 7 ? 1 : i < 30 ? 0.5 : 0.25)));
    const sol = daily(BUY, Array(40).fill(100));
    const m = movesAfter(price, sol, BUY, addDays(BUY, 39));
    expect(m.d7!.vsSol).toBeCloseTo(-0.5);
    expect(m.d30!.vsSol).toBeCloseTo(-0.75);
    expect(m.today.vsSol).toBeCloseTo(-0.75);
    expect(movesAfter(price, sol, BUY, addDays(BUY, 3)).d7).toBeNull();
  });
});

describe("repeated signs", () => {
  const sign = (key: DatedSign["key"], status: DatedSign["status"]): DatedSign => ({ key, label: key, status, detail: "", receipts: [] });
  it("counts dated signs only, and says when a sign could not be checked", () => {
    const losses = [
      { signs: [sign("holders_falling", "visible"), sign("price_vs_sol", "cant_check")] },
      { signs: [sign("holders_falling", "visible"), sign("price_vs_sol", "cant_check")] },
      { signs: [sign("holders_falling", "not_seen"), sign("price_vs_sol", "cant_check")] },
    ];
    const p = patterns(losses);
    expect(p[0]!.sentence).toBe("Holder counts were already falling before 2 of your 3 biggest losses.");
    expect(p.find((x) => x.key === "price_vs_sol")!.sentence).toMatch(/could not be checked/);
  });
  it("names the group when some examined losses have no known purchase day", () => {
    const losses = [
      { signs: [sign("holders_falling", "visible")] },
      { signs: [sign("holders_falling", "cant_check")] },
    ];
    const p = patterns(losses, 5);
    expect(p[0]!.sentence).toBe("Holder counts were already falling before 1 of the 1 loss where it could be checked, among the 2 of your 5 biggest losses with a known purchase day.");
  });
});

describe("share ranges", () => {
  it("never shows an exact amount", () => {
    expect(usdRange(2_694_790)).toBe("a gain of $2M–$5M");
    expect(usdRange(-15_300)).toBe("a loss of $10K–$20K");
    expect(usdRange(400)).toBe("less than $1K either way");
    expect(usdRange(2e10)).toBe("a gain of over $10B");
  });
});
