// Wallet Hindsight: "Clear dead tokens". Builds, by hand, a Solana transaction that
// contains ONLY SPL Token / Token-2022 BurnChecked and CloseAccount instructions for
// token accounts the user ticked, with the rent refund going back to the user's own
// wallet. No other instruction, no transfer, no fee to anyone. Pure functions only
// (no DOM, no network), shared by the page and the tests, and the page re-checks every
// message with verifyMessage() before it is simulated or shown to Phantom.

export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const TOKEN_PROGRAMS = new Set([TOKEN_PROGRAM, TOKEN_2022_PROGRAM]);
/** Only accounts whose whole balance is worth less than this (in USD) may be cleared. */
export const DUST_USD = 0.01;
/** Accounts per transaction. Each needs up to two instructions; larger sets are split. */
export const MAX_PER_TX = 8;
/** Solana's limit for one transaction, in bytes. */
export const MAX_TX_BYTES = 1232;
/** Instruction numbers in the SPL Token program (the same in Token-2022). */
export const IX = { CLOSE_ACCOUNT: 9, BURN_CHECKED: 15 };

// ---------- base58 ----------
const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const MAP = new Map([...ALPHABET].map((c, i) => [c, i]));

export function b58decode(s) {
  if (typeof s !== "string" || !s.length) throw new Error("empty base58 string");
  let zeros = 0;
  while (zeros < s.length && s[zeros] === "1") zeros++;
  const bytes = []; // little-endian while building
  for (const ch of s) {
    let carry = MAP.get(ch);
    if (carry === undefined) throw new Error("not base58");
    for (let i = 0; i < bytes.length; i++) { carry += bytes[i] * 58; bytes[i] = carry & 0xff; carry >>= 8; }
    while (carry) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  return Uint8Array.from([...new Array(zeros).fill(0), ...bytes.reverse()]);
}

export function b58encode(bytes) {
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  const digits = []; // little-endian base 58
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) { carry += digits[i] * 256; digits[i] = carry % 58; carry = Math.floor(carry / 58); }
    while (carry) { digits.push(carry % 58); carry = Math.floor(carry / 58); }
  }
  return "1".repeat(zeros) + digits.reverse().map((d) => ALPHABET[d]).join("");
}

/** A 32-byte public key from base58, or an error. */
export function pubkeyBytes(s) {
  const b = b58decode(s);
  if (b.length !== 32) throw new Error(`not a 32-byte key: ${s}`);
  return b;
}

// ---------- which accounts may be cleared ----------

/**
 * Sort the user's token accounts (from RPC getTokenAccountsByOwner, jsonParsed) into:
 *   dust:     whole balance worth under $0.01 by CoinGecko's price (or an empty account): may be cleared;
 *   unknown:  no CoinGecko price, so the value is unknown: never included;
 *   valuable: worth $0.01 or more: never included;
 *   blocked:  cannot be cleared by the owner (frozen, wrapped SOL, someone else can close it, not owned by the user).
 * `prices` maps mint -> USD price (number) or null/undefined when CoinGecko has none.
 */
export function classifyAccounts(owner, accounts, prices) {
  const out = { dust: [], unknown: [], valuable: [], blocked: [] };
  for (const a of accounts) {
    const row = { ...a, valueUsd: null, reason: null };
    if (!TOKEN_PROGRAMS.has(a.program)) { row.reason = "not a token account"; out.blocked.push(row); continue; }
    if (a.owner !== owner) { row.reason = "not owned by this wallet"; out.blocked.push(row); continue; }
    if (a.isNative) { row.reason = "wrapped SOL: unwrap it in your wallet instead"; out.blocked.push(row); continue; }
    if (a.state === "frozen") { row.reason = "frozen by the token's creator"; out.blocked.push(row); continue; }
    if (a.closeAuthority && a.closeAuthority !== owner) { row.reason = "someone else is allowed to close it"; out.blocked.push(row); continue; }
    let raw;
    try { raw = BigInt(a.amount); } catch { row.reason = "unreadable balance"; out.blocked.push(row); continue; }
    if (raw < 0n || !Number.isInteger(a.decimals) || a.decimals < 0 || a.decimals > 255) { row.reason = "unreadable balance"; out.blocked.push(row); continue; }
    if (raw === 0n) { row.valueUsd = 0; out.dust.push(row); continue; }
    const price = prices?.[a.mint];
    if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) { out.unknown.push(row); continue; }
    row.valueUsd = Number(a.uiAmountString ?? 0) * price;
    if (!Number.isFinite(row.valueUsd)) { row.valueUsd = null; out.unknown.push(row); continue; }
    (row.valueUsd < DUST_USD ? out.dust : out.valuable).push(row);
  }
  return out;
}

// ---------- building the message ----------

function compactU16(n) {
  const out = [];
  for (;;) { let b = n & 0x7f; n >>= 7; if (n) { out.push(b | 0x80); } else { out.push(b); return out; } }
}
function u64le(v) {
  const out = new Uint8Array(8);
  let x = BigInt(v);
  if (x < 0n || x > 0xffffffffffffffffn) throw new Error("amount out of range");
  for (let i = 0; i < 8; i++) { out[i] = Number(x & 0xffn); x >>= 8n; }
  return out;
}

/** The instructions for one account: BurnChecked (only when it holds tokens), then CloseAccount to the owner. */
export function instructionsFor(owner, a) {
  const ixs = [];
  if (BigInt(a.amount) > 0n) {
    ixs.push({ program: a.program, keys: [{ key: a.pubkey, w: true }, { key: a.mint, w: true }, { key: owner, w: false, s: true }], data: Uint8Array.from([IX.BURN_CHECKED, ...u64le(a.amount), a.decimals]) });
  }
  ixs.push({ program: a.program, keys: [{ key: a.pubkey, w: true }, { key: owner, w: true }, { key: owner, w: false, s: true }], data: Uint8Array.from([IX.CLOSE_ACCOUNT]) });
  return ixs;
}

/**
 * A legacy transaction message: the owner pays the network fee and signs; every instruction
 * is a token-program BurnChecked or CloseAccount on one of `accounts`. Each account must be
 * clearable dust (checked again here); anything else throws.
 */
export function buildMessage(owner, blockhash, accounts) {
  if (!accounts.length) throw new Error("no accounts");
  if (accounts.length > MAX_PER_TX) throw new Error(`at most ${MAX_PER_TX} accounts per transaction`);
  const seen = new Set();
  for (const a of accounts) {
    if (!isDust(owner, a)) throw new Error(`not clearable: ${a.pubkey}`);
    if (seen.has(a.pubkey)) throw new Error("duplicate account");
    seen.add(a.pubkey);
  }
  const ixs = accounts.flatMap((a) => instructionsFor(owner, a));
  // Account order: signer first (the owner, writable: it pays the fee and receives the rent),
  // then writable token accounts and mints, then the read-only programs.
  const writable = [], programs = [];
  for (const ix of ixs) {
    for (const k of ix.keys) if (k.key !== owner && !writable.includes(k.key)) writable.push(k.key);
    if (!programs.includes(ix.program)) programs.push(ix.program);
  }
  const keys = [owner, ...writable, ...programs];
  const index = new Map(keys.map((k, i) => [k, i]));
  const bytes = [1, 0, programs.length, ...compactU16(keys.length)];
  for (const k of keys) bytes.push(...pubkeyBytes(k));
  bytes.push(...pubkeyBytes(blockhash));
  bytes.push(...compactU16(ixs.length));
  for (const ix of ixs) {
    bytes.push(index.get(ix.program), ...compactU16(ix.keys.length), ...ix.keys.map((k) => index.get(k.key)), ...compactU16(ix.data.length), ...ix.data);
  }
  return Uint8Array.from(bytes);
}

/** The dust rule used by the builder: a classified row whose value is known and under $0.01. */
export function isDust(owner, a) {
  return !!a && TOKEN_PROGRAMS.has(a.program) && a.owner === owner && !a.isNative && a.state !== "frozen"
    && (!a.closeAuthority || a.closeAuthority === owner)
    && typeof a.valueUsd === "number" && Number.isFinite(a.valueUsd) && a.valueUsd >= 0 && a.valueUsd < DUST_USD
    && Number.isInteger(a.decimals) && /^\d+$/.test(String(a.amount));
}

/** Full transaction bytes: one signature slot (zeros until Phantom signs) plus the message. */
export function unsignedTransaction(message) {
  return Uint8Array.from([1, ...new Array(64).fill(0), ...message]);
}
export const txSize = (message) => 1 + 64 + message.length;

/** Split the ticked accounts into transactions under both caps (count and bytes). */
export function planBatches(owner, accounts, blockhash = "11111111111111111111111111111111") {
  const batches = [];
  let cur = [];
  for (const a of accounts) {
    const next = [...cur, a];
    if (next.length > MAX_PER_TX || txSize(buildMessage(owner, blockhash, next)) > MAX_TX_BYTES) { batches.push(cur); cur = [a]; }
    else cur = next;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

// ---------- reading a message back (the safety check before anything is signed) ----------

function readCompact(b, o) {
  let n = 0, shift = 0;
  for (;;) { const x = b[o.i++]; n |= (x & 0x7f) << shift; if (!(x & 0x80)) return n; shift += 7; }
}

export function decodeMessage(bytes) {
  const b = bytes, o = { i: 0 };
  if (b[0] & 0x80) throw new Error("versioned messages are not used here");
  const header = { signers: b[o.i++], readonlySigned: b[o.i++], readonlyUnsigned: b[o.i++] };
  const n = readCompact(b, o);
  const keys = [];
  for (let k = 0; k < n; k++) { keys.push(b58encode(b.slice(o.i, o.i + 32))); o.i += 32; }
  const blockhash = b58encode(b.slice(o.i, o.i + 32)); o.i += 32;
  const m = readCompact(b, o);
  const instructions = [];
  for (let k = 0; k < m; k++) {
    const program = keys[b[o.i++]];
    const na = readCompact(b, o);
    const accounts = [];
    for (let j = 0; j < na; j++) accounts.push(keys[b[o.i++]]);
    const nd = readCompact(b, o);
    const data = b.slice(o.i, o.i + nd); o.i += nd;
    instructions.push({ program, accounts, data });
  }
  if (o.i !== b.length) throw new Error("trailing bytes");
  const writable = (i) => (i < header.signers ? i < header.signers - header.readonlySigned : i < n - header.readonlyUnsigned);
  return { header, keys, blockhash, instructions, writable };
}

/**
 * Check a built message before simulating or signing it. Throws unless:
 * one signer (the owner, who pays the fee); every instruction is a token-program BurnChecked
 * or CloseAccount; every touched token account is one of `allowed`; every burn is signed by
 * the owner; every close sends the rent to the owner. Returns the decoded message.
 */
export function verifyMessage(bytes, owner, allowed) {
  const msg = decodeMessage(bytes);
  const ok = new Map(allowed.map((a) => [a.pubkey, a]));
  if (msg.header.signers !== 1 || msg.header.readonlySigned !== 0) throw new Error("must have exactly one signer");
  if (msg.keys[0] !== owner) throw new Error("the fee payer must be the wallet itself");
  if (!msg.instructions.length) throw new Error("no instructions");
  for (const ix of msg.instructions) {
    if (!TOKEN_PROGRAMS.has(ix.program)) throw new Error(`unexpected program ${ix.program}`);
    const op = ix.data[0];
    const acct = ok.get(ix.accounts[0]);
    if (!acct) throw new Error(`unexpected account ${ix.accounts[0]}`);
    if (acct.program !== ix.program) throw new Error("program does not match the account");
    if (op === IX.BURN_CHECKED) {
      if (ix.data.length !== 10 || ix.accounts.length !== 3) throw new Error("malformed burn");
      if (ix.accounts[1] !== acct.mint) throw new Error("burn names the wrong mint");
      if (ix.accounts[2] !== owner) throw new Error("burn must be signed by the wallet");
      let amt = 0n;
      for (let i = 8; i >= 1; i--) amt = (amt << 8n) | BigInt(ix.data[i]);
      if (amt !== BigInt(acct.amount) || ix.data[9] !== acct.decimals) throw new Error("burn amount does not match the balance");
    } else if (op === IX.CLOSE_ACCOUNT) {
      if (ix.data.length !== 1 || ix.accounts.length !== 3) throw new Error("malformed close");
      if (ix.accounts[1] !== owner) throw new Error("rent must go back to the wallet");
      if (ix.accounts[2] !== owner) throw new Error("close must be signed by the wallet");
    } else throw new Error(`instruction ${op} is not burn or close`);
  }
  return msg;
}

/** Lamports to SOL text: 0.00203928 SOL. */
export const solText = (lamports) => `${(Number(lamports) / 1e9).toFixed(Math.abs(Number(lamports)) < 1e7 ? 6 : 4)} SOL`;
