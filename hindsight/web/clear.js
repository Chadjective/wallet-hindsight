// Wallet Hindsight: the "Clear dead tokens" screen. The transaction is built in burn.js,
// checked with verifyMessage() and simulated before Phantom is ever asked to sign.
import { b58encode, buildMessage, classifyAccounts, planBatches, solText, unsignedTransaction, verifyMessage, DUST_USD, MAX_PER_TX, TOKEN_2022_PROGRAM } from "./burn.js";

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (k) => `${k.slice(0, 4)}…${k.slice(-4)}`;
const b64 = (bytes) => { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s); };
const usdTiny = (v) => (v === 0 ? "$0" : v < 0.0001 ? "under $0.0001" : `$${v.toFixed(4)}`);

const state = { owner: null, data: null, cls: null, ticked: new Set(), sims: null, busy: false, sent: [] };

async function post(path, body) {
  const r = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j;
}
const provider = () => { const p = window.phantom?.solana ?? window.solana; return p?.isPhantom ? p : null; };
const accountsFor = (rows) => rows.map((a) => ({ pubkey: a.pubkey, mint: a.mint, program: a.program, amount: a.amount, decimals: a.decimals }));
const tickedRows = () => state.cls.dust.filter((a) => state.ticked.has(a.pubkey));

export function initClear() {
  document.addEventListener("click", (e) => {
    if (e.target.closest("#clear-connect")) connect();
    if (e.target.closest("#clear-all")) { state.cls.dust.forEach((a) => state.ticked.add(a.pubkey)); state.sims = null; draw(); }
    if (e.target.closest("#clear-none")) { state.ticked.clear(); state.sims = null; draw(); }
    if (e.target.closest("#clear-sim")) simulateAll();
    if (e.target.closest("#clear-go")) signAll();
    if (e.target.closest("#clear-refresh")) load();
  });
  document.addEventListener("change", (e) => {
    const box = e.target.closest("input[data-acct]");
    if (box) { box.checked ? state.ticked.add(box.dataset.acct) : state.ticked.delete(box.dataset.acct); state.sims = null; drawActions(); }
    if (e.target.id === "clear-understand") drawActions();
  });
}

async function connect() {
  const p = provider();
  const body = $("#clear-body");
  if (!p) { body.innerHTML = `<p>Phantom was not found in this browser. <a href="https://phantom.app/" target="_blank" rel="noopener">Get Phantom</a>. Clearing needs your wallet to approve, so a pasted address is not enough.</p>`; return; }
  try {
    const { publicKey } = await p.connect();
    state.owner = publicKey.toString();
    await load();
  } catch (err) { body.innerHTML = `<p class="error">${esc(err?.message || "Could not connect.")}</p><button id="clear-connect" class="av-btn primary" type="button">Try again</button>`; }
}

async function load() {
  const body = $("#clear-body");
  body.innerHTML = `<div class="av-card progress"><span class="spinner" aria-hidden="true"></span><div>Reading your token accounts and CoinGecko prices…</div></div>`;
  try {
    state.data = await post("/api/dust/accounts", { owner: state.owner });
    state.cls = classifyAccounts(state.owner, state.data.accounts, state.data.prices);
    state.ticked.clear(); state.sims = null; state.sent = [];
    draw();
  } catch (err) { body.innerHTML = `<p class="error">${esc(err.message)}</p><button id="clear-refresh" class="av-btn" type="button">Try again</button>`; }
}

function draw() {
  const { cls, data } = state;
  const body = $("#clear-body");
  let h = `<p class="faint">Connected: ${esc(short(state.owner))} · read ${new Date(data.readAt).toLocaleTimeString()} · <button class="linklike" id="clear-refresh" type="button">read again</button></p>`;
  h += `<div class="av-stats">
    <div class="av-stat"><div class="num">${cls.dust.length}</div><div class="cap">Worth under $0.01</div><div class="sub">can be cleared</div></div>
    <div class="av-stat"><div class="num">${cls.unknown.length}</div><div class="cap">Value unknown</div><div class="sub">not included</div></div>
    <div class="av-stat"><div class="num">${cls.valuable.length}</div><div class="cap">Worth $0.01 or more</div><div class="sub">not included</div></div>
    <div class="av-stat"><div class="num">${cls.blocked.length}</div><div class="cap">Can't be cleared</div><div class="sub">not included</div></div>
  </div>`;

  h += `<div class="av-card"><p class="av-label">Worth under $0.01 · tick the ones to clear</p>`;
  if (!cls.dust.length) h += `<p class="muted">No token account in this wallet is worth under $0.01 by CoinGecko's price.</p>`;
  else {
    h += `<p class="share-actions"><button id="clear-all" class="av-btn" type="button">Tick all ${cls.dust.length}</button><button id="clear-none" class="av-btn" type="button">Untick all</button></p>
      <div class="av-table-wrap"><table class="av-table clear-table"><thead><tr><th></th><th>Token</th><th class="num col-bal">Balance</th><th class="num">Value</th><th class="num">Deposit back</th></tr></thead><tbody>
      ${cls.dust.map((a) => `<tr><td><input type="checkbox" data-acct="${esc(a.pubkey)}" aria-label="Clear ${esc(short(a.mint))}"${state.ticked.has(a.pubkey) ? " checked" : ""}${state.busy ? " disabled" : ""}></td><td><a href="https://solscan.io/token/${esc(a.mint)}" target="_blank" rel="noopener">${esc(short(a.mint))}</a>${a.program === TOKEN_2022_PROGRAM ? ` <span class="faint">Token-2022</span>` : ""}</td><td class="num col-bal">${esc(a.uiAmountString)}</td><td class="num">${a.amount === "0" ? "$0 (empty)" : usdTiny(a.valueUsd)}</td><td class="num">${solText(a.lamports)}</td></tr>`).join("")}
      </tbody></table></div>`;
  }
  h += `</div>`;

  if (cls.unknown.length) h += `<details class="more av-card"><summary>${cls.unknown.length} token account${cls.unknown.length > 1 ? "s" : ""}: value unknown, not included</summary><p class="prose muted">CoinGecko has no price for these tokens, so their value is unknown. Hindsight never offers to burn them.</p><ul class="mono-list">${cls.unknown.map((a) => `<li>${esc(short(a.mint))} · ${esc(a.uiAmountString)} tokens</li>`).join("")}</ul>${data.notPriced?.length ? `<p class="faint">${data.notPriced.length} more tokens were not priced (at most 300 per wallet).</p>` : ""}</details>`;
  if (cls.blocked.length) h += `<details class="more av-card"><summary>${cls.blocked.length} account${cls.blocked.length > 1 ? "s" : ""} you can't clear here</summary><ul class="mono-list">${cls.blocked.map((a) => `<li>${esc(short(a.mint))} · ${esc(a.reason)}</li>`).join("")}</ul></details>`;

  h += `<div class="av-card" id="clear-actions">${actionsHtml()}</div>`;
  h += `<details class="receipts av-card"><summary>${data.receipts.length} CoinGecko price receipt${data.receipts.length === 1 ? "" : "s"} · token accounts from a Solana RPC node</summary><ol>${data.receipts.map((r) => `<li>${esc(r.source)} · ${esc(r.endpoint)} · ${esc(r.fetchedAt)}<br>${esc(r.url)}<br>sha256 ${esc(r.bodySha256)}</li>`).join("")}</ol></details>
    <p class="faint">Values use CoinGecko's on-chain token price times the balance. An account counts only when its whole balance is worth under $${DUST_USD}; an empty account is worth $0. Data provided by <a href="https://www.coingecko.com/en/api">CoinGecko</a>.</p>`;
  body.innerHTML = h;
}

function drawActions() {
  const el = $("#clear-actions");
  if (el) el.innerHTML = actionsHtml();
}

/** The "check, then clear" card: what is ticked, the simulation, the permanent-burn confirmation. */
function actionsHtml() {
  const ticked = tickedRows();
  const rent = ticked.reduce((s, a) => s + a.lamports, 0);
  const understood = $("#clear-understand")?.checked ?? false;
  let h = `<p class="av-label">Check, then clear</p>`;
  if (!ticked.length) h += `<p class="muted">Tick at least one account above.</p>`;
  else {
    const n = Math.ceil(ticked.length / MAX_PER_TX);
    h += `<p>${ticked.length} account${ticked.length > 1 ? "s" : ""} ticked · ${solText(rent)} in deposits${n > 1 ? ` · at least ${n} transactions of up to ${MAX_PER_TX} accounts, each approved separately in Phantom` : ""}.</p>
      <p><button id="clear-sim" class="av-btn" type="button"${state.busy ? " disabled" : ""}>Simulate first (no signature)</button></p>`;
  }
  if (state.sims) {
    const all = state.sims.every((x) => x.sim.ok);
    const change = state.sims.reduce((s, x) => s + ((x.sim.lamportsAfter ?? 0) - x.sim.lamportsBefore), 0);
    h += `<div class="av-callout ${all ? "ok" : "critical"}"><p class="av-label" style="margin:0 0 4px">Simulation on the Solana network${state.sims[0] ? ` · ${new Date(state.sims[0].sim.simulatedAt).toLocaleTimeString()}` : ""}</p><ul class="mono-list">${state.sims.map((x, i) => `<li>Transaction ${i + 1} of ${state.sims.length}: ${x.batch.length} account${x.batch.length > 1 ? "s" : ""}, ${x.sim.ok ? `passes · your SOL goes up by ${x.sim.lamportsAfter === null ? "—" : solText(x.sim.lamportsAfter - x.sim.lamportsBefore)} (${solText(x.batch.reduce((s, a) => s + a.lamports, 0))} deposits back${x.sim.feeLamports !== null ? `, network fee ${solText(x.sim.feeLamports)}` : ""})` : `fails: ${esc(JSON.stringify(x.sim.err))}`}</li>`).join("")}</ul>
      ${all ? `<p class="big-line">In total, about <b>${solText(change)}</b> comes back to your wallet.</p>` : `<p>Nothing can be signed while a simulation fails.</p>${state.sims.filter((x) => !x.sim.ok).map((x) => `<pre class="logs">${esc(x.sim.logs.join("\n"))}</pre>`).join("")}`}</div>`;
    if (all) h += `<label class="understand"><input type="checkbox" id="clear-understand"${understood ? " checked" : ""}> I understand burning is permanent and these tokens will be destroyed.</label>
      <p><button id="clear-go" class="av-btn primary" type="button"${!understood || state.busy ? " disabled" : ""}>Burn and close ${ticked.length} account${ticked.length > 1 ? "s" : ""} with Phantom</button></p>`;
  }
  if (state.sent.length) h += `<ul class="mono-list">${state.sent.map((s) => `<li>${s.sig ? `Transaction ${s.i}: sent · <a href="https://solscan.io/tx/${esc(s.sig)}" target="_blank" rel="noopener">${esc(short(s.sig))}</a>` : `Transaction ${s.i}: ${esc(s.error)}`}</li>`).join("")}</ul>`;
  if (state.sent.some((s) => s.sig) && !state.busy) h += `<p><button id="clear-refresh" class="av-btn" type="button">Read my accounts again</button></p>`;
  return h;
}

/** Build the batches for the ticked accounts with a fresh blockhash, check each, and simulate it. */
async function buildAndSimulate() {
  const rows = tickedRows();
  const { blockhash } = await post("/api/dust/blockhash", {});
  const out = [];
  for (const batch of planBatches(state.owner, rows, blockhash)) {
    const msg = buildMessage(state.owner, blockhash, batch);
    verifyMessage(msg, state.owner, batch);
    const sim = await post("/api/dust/simulate", { owner: state.owner, tx: b64(unsignedTransaction(msg)), accounts: accountsFor(batch) });
    out.push({ batch, msg, sim });
  }
  return out;
}

async function simulateAll() {
  state.busy = true; draw();
  try { state.sims = await buildAndSimulate(); }
  catch (err) { state.sims = null; state.sent = [{ i: "—", error: err.message }]; }
  state.busy = false; draw();
}

/** Ask Phantom to sign and send one checked message. */
async function phantomSend(p, msg) {
  try {
    const r = await p.request({ method: "signAndSendTransaction", params: { message: b58encode(msg) } });
    return r.signature;
  } catch (err) {
    if (err?.code === 4001) throw err; // the user said no: do not ask again
    // Some Phantom versions take a transaction object only; give one that serialises to the same checked bytes.
    const r = await p.signAndSendTransaction({ serializeMessage: () => msg, serialize: () => unsignedTransaction(msg), signatures: [] });
    return r.signature;
  }
}

async function signAll() {
  const p = provider();
  if (!p) return;
  state.busy = true; state.sent = []; draw();
  try {
    // Rebuild with a fresh blockhash and simulate again right before signing.
    const fresh = await buildAndSimulate();
    if (!fresh.every((x) => x.sim.ok)) { state.sims = fresh; throw new Error("A simulation failed just before signing, so nothing was sent."); }
    for (let i = 0; i < fresh.length; i++) {
      const { msg, batch } = fresh[i];
      verifyMessage(msg, state.owner, batch);
      try { state.sent.push({ i: i + 1, sig: await phantomSend(p, msg) }); }
      catch (err) { state.sent.push({ i: i + 1, error: err?.code === 4001 ? "you declined in Phantom; nothing was sent" : err?.message || "Phantom did not send it" }); break; }
      draw();
    }
  } catch (err) { state.sent.push({ i: "—", error: err.message }); }
  state.busy = false; state.sims = null; draw();
}
