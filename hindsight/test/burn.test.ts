import { describe, expect, it } from "vitest";
import {
  b58decode, b58encode, buildMessage, classifyAccounts, decodeMessage, planBatches, pubkeyBytes, txSize, unsignedTransaction, verifyMessage,
  DUST_USD, IX, MAX_PER_TX, MAX_TX_BYTES, TOKEN_2022_PROGRAM, TOKEN_PROGRAM, TOKEN_PROGRAMS,
} from "../web/burn.js";

// Real-format keys (32 bytes each), made from fixed bytes so the tests need no network.
const key = (n: number) => b58encode(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? n : (n * 7 + i) % 256)));
const OWNER = key(1), OTHER = key(2), BLOCKHASH = key(3), SYSTEM = "11111111111111111111111111111111";
let next = 10;
const acct = (over: Record<string, unknown> = {}) => ({
  pubkey: key(next++), mint: key(next++), owner: OWNER, program: TOKEN_PROGRAM, amount: "5000", decimals: 6, uiAmountString: "0.005",
  lamports: 2039280, state: "initialized", isNative: false, closeAuthority: null, ...over,
});

describe("base58", () => {
  it("round-trips real program ids and the all-zero key", () => {
    for (const k of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM, SYSTEM, OWNER]) {
      expect(pubkeyBytes(k).length).toBe(32);
      expect(b58encode(b58decode(k))).toBe(k);
    }
    expect([...b58decode(SYSTEM)].every((b) => b === 0)).toBe(true);
    expect(() => b58decode("0OIl")).toThrow();
  });
});

describe("value filter", () => {
  it("offers only accounts worth under $0.01, plus empty accounts", () => {
    const cheap = acct({ uiAmountString: "100", amount: "100000000" });
    const exact = acct({ uiAmountString: "1", amount: "1000000" });
    const empty = acct({ amount: "0", uiAmountString: "0" });
    const c: any = classifyAccounts(OWNER, [cheap, exact, empty], { [cheap.mint]: 0.00009, [exact.mint]: DUST_USD });
    expect(c.dust.map((a: any) => a.pubkey)).toEqual([cheap.pubkey, empty.pubkey]);
    expect(c.dust[0].valueUsd).toBeCloseTo(0.009);
    expect(c.dust[1].valueUsd).toBe(0);
    expect(c.valuable.map((a: any) => a.pubkey)).toEqual([exact.pubkey]); // $0.01 exactly is not dust
  });

  it("excludes anything whose value is unknown: no price, a zero price, or an unreadable balance", () => {
    const noPrice = acct(), zero = acct(), nan = acct({ uiAmountString: "abc" });
    const c: any = classifyAccounts(OWNER, [noPrice, zero, nan], { [zero.mint]: 0, [nan.mint]: 1 });
    expect(c.dust).toEqual([]);
    expect(c.unknown.map((a: any) => a.pubkey)).toEqual([noPrice.pubkey, zero.pubkey, nan.pubkey]);
  });

  it("never offers accounts the owner cannot or should not clear", () => {
    const rows = [acct({ state: "frozen" }), acct({ isNative: true }), acct({ closeAuthority: OTHER }), acct({ owner: OTHER }), acct({ program: SYSTEM })];
    const c: any = classifyAccounts(OWNER, rows, Object.fromEntries(rows.map((r) => [r.mint, 0.000001])));
    expect(c.dust).toEqual([]);
    expect(c.blocked.length).toBe(5);
  });
});

describe("instruction builder", () => {
  const dust = (over: Record<string, unknown> = {}) => ({ ...acct(over), valueUsd: 0.000005, ...over });

  it("contains only token-program BurnChecked and CloseAccount, signed by the owner, rent to the owner", () => {
    const rows = [dust(), dust({ program: TOKEN_2022_PROGRAM }), dust({ amount: "0", valueUsd: 0 })];
    const msg = buildMessage(OWNER, BLOCKHASH, rows);
    const m = decodeMessage(msg);
    expect(m.header).toEqual({ signers: 1, readonlySigned: 0, readonlyUnsigned: 2 });
    expect(m.keys[0]).toBe(OWNER); // fee payer and only signer
    expect(m.blockhash).toBe(BLOCKHASH);
    expect(m.instructions.every((ix: any) => TOKEN_PROGRAMS.has(ix.program))).toBe(true);
    expect(m.instructions.map((ix: any) => ix.data[0])).toEqual([IX.BURN_CHECKED, IX.CLOSE_ACCOUNT, IX.BURN_CHECKED, IX.CLOSE_ACCOUNT, IX.CLOSE_ACCOUNT]);
    // Each account's instructions go to that account's own program.
    expect(m.instructions.map((ix: any) => ix.program)).toEqual([TOKEN_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_2022_PROGRAM, TOKEN_PROGRAM]);
    for (const ix of m.instructions) {
      if (ix.data[0] === IX.CLOSE_ACCOUNT) { expect(ix.accounts[1]).toBe(OWNER); expect(ix.accounts[2]).toBe(OWNER); }
      else expect(ix.accounts[2]).toBe(OWNER);
    }
    // The only keys are the owner, the ticked accounts, their mints and the two programs: nobody else.
    const allowed = new Set([OWNER, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ...rows.flatMap((r) => [r.pubkey, r.mint])]);
    expect(m.keys.every((k: string) => allowed.has(k))).toBe(true);
    expect(m.keys).not.toContain(rows[2]!.mint); // an empty account is closed without a burn, so its mint is not touched
    expect(() => verifyMessage(msg, OWNER, rows)).not.toThrow();
  });

  it("burns exactly the balance, as a little-endian u64, with the mint's decimals", () => {
    const big = dust({ amount: "18446744073709551615", decimals: 9 });
    const ix: any = decodeMessage(buildMessage(OWNER, BLOCKHASH, [big])).instructions[0];
    expect([...ix.data]).toEqual([IX.BURN_CHECKED, 255, 255, 255, 255, 255, 255, 255, 255, 9]);
    const small = dust({ amount: "258", decimals: 2 });
    expect([...(decodeMessage(buildMessage(OWNER, BLOCKHASH, [small])).instructions[0] as any).data]).toEqual([15, 2, 1, 0, 0, 0, 0, 0, 0, 2]);
  });

  it("refuses accounts worth $0.01 or more, of unknown value, or not clearable", () => {
    expect(() => buildMessage(OWNER, BLOCKHASH, [dust({ valueUsd: 0.01 })])).toThrow(/not clearable/);
    expect(() => buildMessage(OWNER, BLOCKHASH, [dust({ valueUsd: null })])).toThrow(/not clearable/);
    expect(() => buildMessage(OWNER, BLOCKHASH, [acct()])).toThrow(/not clearable/); // never classified: no value
    expect(() => buildMessage(OWNER, BLOCKHASH, [dust({ owner: OTHER })])).toThrow(/not clearable/);
    expect(() => buildMessage(OWNER, BLOCKHASH, [dust({ state: "frozen" })])).toThrow(/not clearable/);
    expect(() => buildMessage(OWNER, BLOCKHASH, [dust({ closeAuthority: OTHER })])).toThrow(/not clearable/);
    expect(() => buildMessage(OWNER, BLOCKHASH, [dust({ isNative: true })])).toThrow(/not clearable/);
    expect(() => buildMessage(OWNER, BLOCKHASH, [])).toThrow();
    const d = dust();
    expect(() => buildMessage(OWNER, BLOCKHASH, [d, d])).toThrow(/duplicate/);
    expect(() => buildMessage(OWNER, BLOCKHASH, Array.from({ length: MAX_PER_TX + 1 }, () => dust()))).toThrow(/at most/);
  });

  it("splits large selections into transactions under Solana's size limit", () => {
    const rows = Array.from({ length: 20 }, () => dust());
    const batches = planBatches(OWNER, rows, BLOCKHASH);
    expect(batches.map((b: unknown[]) => b.length)).toEqual([8, 8, 4]);
    for (const b of batches) expect(txSize(buildMessage(OWNER, BLOCKHASH, b))).toBeLessThanOrEqual(MAX_TX_BYTES);
    expect(batches.flat()).toEqual(rows);
    const tx = unsignedTransaction(buildMessage(OWNER, BLOCKHASH, batches[2]));
    expect(tx[0]).toBe(1);
    expect(tx.length).toBe(txSize(buildMessage(OWNER, BLOCKHASH, batches[2])));
  });
});

describe("the check before signing", () => {
  const dust = (over: Record<string, unknown> = {}) => ({ ...acct(over), valueUsd: 0, ...over });
  // Re-encode a decoded message after tampering with it, to prove verifyMessage catches it.
  const compact = (n: number) => { const o: number[] = []; for (;;) { const b = n & 0x7f; n >>= 7; if (n) o.push(b | 0x80); else { o.push(b); return o; } } };
  function encode(m: any): Uint8Array {
    const idx = (k: string) => { let i = m.keys.indexOf(k); if (i < 0) { m.keys.push(k); m.header.readonlyUnsigned++; i = m.keys.length - 1; } return i; };
    const ixBytes: number[] = [];
    for (const ix of m.instructions) ixBytes.push(idx(ix.program), ...compact(ix.accounts.length), ...ix.accounts.map(idx), ...compact(ix.data.length), ...ix.data);
    return Uint8Array.from([m.header.signers, m.header.readonlySigned, m.header.readonlyUnsigned, ...compact(m.keys.length), ...m.keys.flatMap((k: string) => [...pubkeyBytes(k)]), ...pubkeyBytes(m.blockhash), ...compact(m.instructions.length), ...ixBytes]);
  }
  const rows = [dust({ amount: "7" }), dust({ amount: "0" })];
  const base = (): any => decodeMessage(buildMessage(OWNER, BLOCKHASH, rows));

  it("accepts the untouched message and survives a re-encode", () => {
    expect(() => verifyMessage(encode(base()), OWNER, rows)).not.toThrow();
  });
  it("refuses rent sent anywhere but the wallet", () => {
    const m = base(); m.instructions[1].accounts[1] = OTHER;
    expect(() => verifyMessage(encode(m), OWNER, rows)).toThrow(/rent must go back/);
  });
  it("refuses any other program, such as a SOL transfer", () => {
    const m = base(); m.instructions.push({ program: SYSTEM, accounts: [OWNER, OTHER], data: Uint8Array.from([2, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0]) });
    expect(() => verifyMessage(encode(m), OWNER, rows)).toThrow(/unexpected program/);
  });
  it("refuses other token instructions, such as a transfer", () => {
    const m = base(); m.instructions[0].data = Uint8Array.from([3, 7, 0, 0, 0, 0, 0, 0, 0]);
    expect(() => verifyMessage(encode(m), OWNER, rows)).toThrow(/not burn or close/);
  });
  it("refuses accounts that were not ticked, a different fee payer, and a wrong burn amount", () => {
    expect(() => verifyMessage(buildMessage(OWNER, BLOCKHASH, rows), OWNER, [rows[0]!])).toThrow(/unexpected account/);
    expect(() => verifyMessage(buildMessage(OWNER, BLOCKHASH, rows), OTHER, rows)).toThrow(/fee payer/);
    expect(() => verifyMessage(buildMessage(OWNER, BLOCKHASH, rows), OWNER, [{ ...rows[0]!, amount: "8" }, rows[1]!])).toThrow(/amount/);
  });
});
