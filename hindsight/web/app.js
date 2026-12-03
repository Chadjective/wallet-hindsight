// Wallet Hindsight web client. No framework, no build step.
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const SENTINEL = "https://avoid-sentinel-production.up.railway.app/#/?mint=";
let DEMO = "7GBD3t2xWGbu9xhQP9r81EEbwhFvSp3Si4ki4gi7Sss6";

// ---------- formatting ----------
function usd(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const s = v < 0 ? "-" : "";
  const a = Math.abs(v);
  if (a >= 1e9) return `${s}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${s}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e4) return `${s}$${Math.round(a / 1e3)}K`;
  if (a >= 1e3) return `${s}$${(a / 1e3).toFixed(1)}K`;
  if (a >= 1) return `${s}$${a.toFixed(0)}`;
  return `${s}$${a.toFixed(2)}`;
}
const signed = (v) => (v === null || v === undefined ? "—" : (v > 0 ? "+" : "") + usd(v));
const cls = (v) => (v > 0 ? "pos" : v < 0 ? "neg" : "");
function price(v) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (v >= 1) return "$" + v.toFixed(2);
  if (v >= 0.01) return "$" + v.toFixed(4);
  return "$" + v.toPrecision(3);
}
const pctOf = (x) => (x === null || x === undefined ? "—" : Math.round(x * 100) + "%");
const pctMove = (x) => { if (x === null || x === undefined) return "—"; const v = x * 100; return (v >= 0 ? "+" : "") + v.toFixed(Math.abs(v) < 10 || (Math.abs(v) > 99 && Math.abs(v) < 100) ? 1 : 0) + "%"; };
const day = (d) => (d ? new Date(d + "T00:00:00Z").toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }) : "—");
const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const tokName = (p) => esc(p.symbol || p.mint.slice(0, 6));

// ---------- receipts ----------
// Number receipts so each token's requests sit together (then a token's trades read as one range).
function orderReceipts(a) {
  const byId = new Map(a.receipts.map((r) => [r.id, r]));
  const order = [];
  const add = (id) => { if (id && byId.has(id) && !order.includes(byId.get(id))) order.push(byId.get(id)); };
  a.headline.receipts.forEach(add);
  add(a.solNow?.receipt);
  for (const p of a.positions) { p.priceReceipts.forEach(add); p.trades.receipts.forEach(add); add(p.avoid?.receipt); }
  a.receipts.forEach((r) => add(r.id));
  a.receipts = order;
}
function makeRef(a) {
  const idx = new Map(a.receipts.map((r, i) => [r.id, i + 1]));
  return (ids) => {
    const n = [...new Set((Array.isArray(ids) ? ids : [ids]).map((id) => idx.get(id)).filter(Boolean))].sort((x, y) => x - y);
    if (!n.length) return "";
    // Collapse runs: [3,4,5,9] -> 3–5, 9
    const parts = [];
    for (let i = 0; i < n.length; i++) {
      let j = i;
      while (j + 1 < n.length && n[j + 1] === n[j] + 1) j++;
      parts.push(j > i ? `<a href="#rc-${n[i]}" data-receipt>${n[i]}–${n[j]}</a>` : `<a href="#rc-${n[i]}" data-receipt>${n[i]}</a>`);
      i = j;
    }
    const shown = parts.length > 3 ? [...parts.slice(0, 2), `+${parts.length - 2} more`] : parts;
    return `<sup>[${shown.join(", ")}]</sup>`;
  };
}

document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-receipt]");
  if (!a) return;
  e.preventDefault();
  const li = document.getElementById(a.getAttribute("href").slice(1));
  if (!li) return;
  li.closest("details").open = true;
  li.scrollIntoView({ behavior: "smooth", block: "center" });
  li.style.background = "var(--flag-bg)";
  setTimeout(() => (li.style.background = ""), 1600);
});

// ---------- the result ----------
function render(a) {
  orderReceipts(a);
  const ref = makeRef(a);
  const h = a.headline;
  let html = "";

  if (a.empty) {
    return `<article class="card"><h2>Nothing to look back on</h2><p>CoinGecko has no token trades on record for <span class="addr">${esc(a.wallet)}</span> on Solana.${ref(h.receipts)}</p>
      <p class="note">It may be a new wallet, a wallet that only holds SOL, or one whose trades CoinGecko does not index. Data provided by <a href="https://www.coingecko.com/en/api" rel="noopener">CoinGecko</a>.</p></article>` + receiptsBlock(a);
  }

  // 1. Headline
  html += `<article class="card"><h2>The headline</h2><div class="addr">${esc(a.wallet)} · checked ${when(a.asOf)}</div>
    <div class="tiles">
      <div class="tile"><div class="k">Profit and loss on meme tokens</div><div class="v ${cls(h.totalUsd)}">${signed(h.totalUsd)}${ref(h.receipts)}</div><div class="s">${signed(h.realizedUsd)} taken · ${signed(h.unrealizedUsd)} on paper</div></div>
      <div class="tile"><div class="k">Tokens traded</div><div class="v">${h.tokensTraded.toLocaleString()}${ref(h.receipts)}</div><div class="s">${usd(h.putInUsd)} put in · ${usd(h.takenOutUsd)} taken out</div></div>
      <div class="tile"><div class="k">Ended in profit</div><div class="v">${h.inProfit.toLocaleString()} <span class="muted" style="font-size:1rem;font-weight:400">of ${h.tokensTraded.toLocaleString()}</span>${ref(h.receipts)}</div><div class="s">${h.inLoss.toLocaleString()} ended in a loss</div></div>
    </div>`;
  const notes = [];
  if (h.excluded.length) notes.push(`Left out as not meme tokens: ${h.excluded.map((x) => esc(x.symbol || x.address.slice(0, 6))).join(", ")}. CoinGecko's wallet-wide figure including them is ${signed((h.walletWide.realizedUsd ?? 0) + (h.walletWide.unrealizedUsd ?? 0))}.`);
  if (h.partial) notes.push(`This wallet has traded ${h.walletWide.totalTokens?.toLocaleString()} tokens; the counts above cover the first ${h.tokensRead.toLocaleString()} CoinGecko returned.`);
  notes.push(`"Taken" is realized profit from sales; "on paper" is the change in value of tokens still held, at today's price.`);
  html += `<p class="note">${notes.join(" ")}</p></article>`;

  // 2. Against SOL
  const ps = a.positions;
  html += `<article class="card"><h2>Against simply holding SOL</h2>`;
  if (a.totals) {
    const t = a.totals;
    const solIds = a.solNow ? [a.solNow.receipt] : [];
    html += `<p class="big-compare">Your trades: <b>${usd(t.yoursUsd)}</b>. Same money in SOL on the same days: <b>${usd(t.solUsd)}</b>${ref(solIds)}.</p>
      <p class="muted">Across ${t.positionsCompared} of the wallet's biggest positions (${usd(t.spentUsd)} put in), ${t.positionsAheadOfSol} did better than SOL would have. Each row's receipts are in the table below. "Your trades" is what the sales brought in plus anything unsold at today's price. The SOL side sells the same share on the same days. <a href="#/how">Method</a>.</p>`;
  } else {
    html += `<p class="muted">— No position could be compared in full (see the notes below).</p>`;
  }
  const comp = ps.filter((p) => p.sol && p.sol.yoursUsd !== null);
  if (comp.length) {
    const max = Math.max(...comp.flatMap((p) => [p.sol.yoursUsd, p.sol.solUsd]), 1);
    html += `<div class="legend"><span><i style="background:var(--s-yours)"></i>Your trades</span><span><i style="background:var(--s-sol)"></i>Same money in SOL</span></div><div class="bars" id="bars">`;
    comp.forEach((p, i) => {
      html += `<div class="lbl" title="${esc(p.name || "")}">${tokName(p)}${p.trades.complete ? "" : "*"}</div>
        <div class="pair" data-i="${i}"><div class="bar" style="width:${(p.sol.yoursUsd / max) * 100}%;background:var(--s-yours)"></div><div class="bar" style="width:${(p.sol.solUsd / max) * 100}%;background:var(--s-sol)"></div>
        <div class="row-val">${usd(p.sol.yoursUsd)} vs ${usd(p.sol.solUsd)}</div></div>`;
    });
    html += `<div class="tip" id="tip" hidden></div></div>`;
  }
  html += `<div class="table-wrap"><table><thead><tr><th>Token</th><th class="num">Put in</th><th class="num">Your trades</th><th class="num">Same money in SOL</th><th class="num">Difference</th></tr></thead><tbody>`;
  for (const p of ps) {
    if (!p.sol || p.sol.yoursUsd === null) { html += `<tr><td class="tok">${tokName(p)}</td><td class="num">${usd(p.pnl.buyUsd)}${ref(p.pnlReceipt)}</td><td colspan="3" class="muted">— not compared†</td></tr>`; continue; }
    const d = p.sol.yoursUsd - p.sol.solUsd;
    const ids = [...p.trades.receipts, ...p.priceReceipts];
    html += `<tr><td class="tok">${tokName(p)}${p.trades.complete ? "" : "*"}</td><td class="num">${usd(p.sol.spentUsd)}${ref(p.trades.receipts)}</td><td class="num">${usd(p.sol.yoursUsd)}${ref(ids)}</td><td class="num">${usd(p.sol.solUsd)}${ref([...p.trades.receipts, a.solNow?.receipt])}</td><td class="num ${cls(d)}">${signed(d)}</td></tr>`;
  }
  html += `</tbody></table></div>`;
  const partial = ps.filter((p) => !p.trades.complete && p.sol);
  if (partial.length) html += `<p class="note">* Not every trade was found, so this row is left out of the totals: ${partial.map((p) => `${tokName(p)}: ${esc(p.notes[0] || "")}`).join(" ")}</p>`;
  const skipped = ps.filter((p) => !p.sol || p.sol.yoursUsd === null);
  if (skipped.length) html += `<p class="note">† ${skipped.map((p) => `${tokName(p)}: ${esc(p.notes[0] || "not enough data to compare.")}`).join(" ")}</p>`;
  const transfer = ps.filter((p) => p.trades.complete && p.sol?.unmatchedSellTokens > 0);
  if (transfer.length) html += `<p class="note">${transfer.map(tokName).join(", ")}: the wallet sold more than its own buys (the rest arrived by transfer), so only the part of each sale covered by its buys is counted, on both sides.</p>`;
  html += `</article>`;

  // 3. Timing
  html += `<article class="card"><h2>Timing</h2><p class="muted">The highest daily price after the wallet's first buy, against its average sell price.</p><div class="table-wrap"><table><thead><tr><th>Token</th><th>First buy</th><th class="num">Later peak</th><th class="num">Average sell</th><th class="num">Sold at</th><th class="num">Now vs peak</th></tr></thead><tbody>`;
  for (const p of ps) {
    const t = p.timing;
    if (!t) { html += `<tr><td class="tok">${tokName(p)}</td><td colspan="5">—</td></tr>`; continue; }
    html += `<tr><td class="tok">${tokName(p)}</td><td>${day(t.firstBuyDay)}${ref(p.trades.receipts)}</td><td class="num">${price(t.peak?.priceUsd)}<div class="muted">${day(t.peak?.day)}</div>${ref(p.priceReceipts)}</td>
      <td class="num">${p.pnl.sellCount ? price(p.pnl.avgSellPriceUsd) + ref(p.pnlReceipt) : "no sales"}</td><td class="num">${p.pnl.sellCount ? pctOf(t.sellShareOfPeak) + " of peak" : "—"}</td><td class="num">${pctMove(t.nowFromPeak)}${ref(p.priceReceipts)}</td></tr>`;
  }
  html += `</tbody></table></div><ul>${ps.filter((p) => p.timing).map((p) => `<li><b>${tokName(p)}</b>: ${esc(p.timingText)}</li>`).join("")}</ul>
    <p class="note">Daily prices miss moves inside a day, so a sale can land above the highest daily price.</p></article>`;

  // 4. Warning signs and records
  html += `<article class="card"><h2>Warning signs and records</h2><p class="muted">AVOID.NET's sourced page for each token, if it has one, and Sentinel's measured warning signs as they stood the day before the wallet's first buy.</p><ul class="records">`;
  for (const p of ps) {
    let r = `<li><div class="rec-head"><b>${tokName(p)}</b>`;
    if (p.avoid) {
      const low = p.avoid.trustScore !== null && p.avoid.trustScore <= 30;
      r += `<a href="${esc(p.avoid.url)}" rel="noopener">AVOID.NET page</a>${p.avoid.trustScore !== null ? ` <span class="tag ${low ? "low" : p.avoid.trustScore >= 70 ? "ok" : ""}">trust score ${p.avoid.trustScore}/100</span>` : ""}${ref(p.avoid.receipt)}`;
    } else r += `<span class="muted">No AVOID.NET page</span>`;
    r += ` · <a href="${SENTINEL}${esc(p.mint)}" rel="noopener">Sentinel brief now →</a></div>`;
    if (p.signals) {
      const measured = p.signals.results.filter((s) => s.value !== null);
      const fired = measured.filter((s) => s.fired);
      r += `<div class="note">The day before the first buy (${day(p.signals.measuredOn)}): ${fired.length ? `${fired.length} of ${measured.length} measured signs had fired.` : measured.length ? `none of ${measured.length} measured signs had fired.` : "not enough price history to measure."}${measured.length ? ref(p.signals.receipts) : ""}</div>`;
      if (measured.length) r += `<ul>${measured.map((s) => `<li>${s.fired ? "● " : ""}${esc(s.label)}: ${pctMove(s.value)}${s.threshold !== null ? ` (fires ${s.direction} ${pctMove(s.threshold)}; came before ${pctOf(s.hitRate)} of past collapses, also fired on ${pctOf(s.falseAlarmRate)} of tokens that did not collapse)` : ""}${s.note ? ` <span class="muted">${esc(s.note)}</span>` : ""}</li>`).join("")}</ul>`;
    } else if (p.trades.firstBuyDay) r += `<div class="note">Bought within its first days of trading: not enough price history before the first buy to measure warning signs.</div>`;
    html += r + `</li>`;
  }
  html += `</ul></article>`;

  // 5. Share
  html += `<article class="card share"><h2>Share it</h2><textarea id="share" readonly>${esc(a.summaryText)}</textarea><div class="row" style="margin-top:8px"><button id="copy" type="button">Copy text</button><span id="copied" class="muted" aria-live="polite"></span></div></article>`;

  return html + receiptsBlock(a);
}

function receiptsBlock(a) {
  let h = `<details class="receipts card"><summary>${a.receipts.length} receipts · ${a.cost.coingeckoCalls} new CoinGecko requests${a.cost.coingeckoFromCache ? `, ${a.cost.coingeckoFromCache} reused from the last few hours` : ""}</summary><ol>`;
  a.receipts.forEach((r, i) => (h += `<li id="rc-${i + 1}">${esc(r.source)} · ${esc(r.endpoint)} · ${esc(r.fetchedAt)}<br>${esc(r.url)}<br>sha256 ${esc(r.bodySha256)}</li>`));
  return h + `</ol></details><p class="muted">Data provided by <a href="https://www.coingecko.com/en/api" rel="noopener">CoinGecko</a>. Not financial advice.</p>`;
}

function wire(a) {
  $("#copy")?.addEventListener("click", async () => {
    const t = $("#share");
    try { await navigator.clipboard.writeText(t.value); $("#copied").textContent = "Copied."; }
    catch { t.select(); $("#copied").textContent = "Select and copy the text above."; }
  });
  const bars = $("#bars"), tip = $("#tip");
  if (!bars) return;
  const comp = a.positions.filter((p) => p.sol && p.sol.yoursUsd !== null);
  bars.addEventListener("mousemove", (e) => {
    const pair = e.target.closest(".pair");
    if (!pair) { tip.hidden = true; return; }
    const p = comp[Number(pair.dataset.i)];
    const d = p.sol.yoursUsd - p.sol.solUsd;
    tip.innerHTML = `<b>${tokName(p)}</b><br>Put in ${usd(p.sol.spentUsd)}<br>Your trades ${usd(p.sol.yoursUsd)}<br>Same money in SOL ${usd(p.sol.solUsd)}<br><span class="${cls(d)}">${signed(d)}</span> against SOL`;
    tip.hidden = false;
    const box = bars.getBoundingClientRect();
    const x = Math.min(e.clientX - box.left + 12, box.width - 200);
    tip.style.left = Math.max(0, x) + "px";
    tip.style.top = e.clientY - box.top + 12 + "px";
  });
  bars.addEventListener("mouseleave", () => (tip.hidden = true));
}

// ---------- loading with progress ----------
let current = 0;
async function analyse(wallet) {
  const out = $("#out");
  $("#wallet").value = wallet;
  if (!WALLET.test(wallet)) { out.innerHTML = `<p class="error">That does not look like a Solana wallet address.</p>`; return; }
  const ticket = ++current;
  const btn = $("#form button"); btn.disabled = true;
  const started = Date.now();
  let delay = 1200;
  try {
    for (;;) {
      const r = await fetch(`/api/analysis?wallet=${encodeURIComponent(wallet)}`);
      const body = await r.json().catch(() => ({}));
      if (ticket !== current) return;
      if (r.status === 200 && body.status === "done") { out.innerHTML = render(body.analysis); wire(body.analysis); return; }
      if (r.status !== 202) throw new Error(body.error || `Request failed (${r.status})`);
      const secs = Math.round((Date.now() - started) / 1000);
      out.innerHTML = `<div class="card progress"><span class="spinner" aria-hidden="true"></span><div><div>${esc(body.progress || "Working…")}</div><div class="muted">${secs}s so far. A first look at a busy wallet can take up to a minute.</div></div></div>`;
      await new Promise((res) => setTimeout(res, delay));
      delay = Math.min(delay * 1.15, 3000);
      if (Date.now() - started > 5 * 60_000) throw new Error("This is taking too long. Try again in a few minutes.");
    }
  } catch (err) {
    if (ticket === current) out.innerHTML = `<p class="error">${esc(err.message)}</p>`;
  } finally {
    if (ticket === current) btn.disabled = false;
  }
}

$("#form").addEventListener("submit", (e) => {
  e.preventDefault();
  location.hash = `#/?wallet=${encodeURIComponent($("#wallet").value.trim())}`;
});

// ---------- How it works (limits come from the server, not typed here) ----------
async function renderHow() {
  const el = $("#how-body");
  if (el.dataset.done) return;
  let L = null;
  try { const h = await (await fetch("/api/health")).json(); L = h.limits; if (h.demoWallet) DEMO = h.demoWallet; } catch { /* shown as — */ }
  const n = (k) => (L && L[k] !== undefined ? String(L[k]) : "—");
  el.innerHTML = `
  <h2>The headline</h2>
  <p>Profit and loss comes from CoinGecko's wallet profit-and-loss endpoint, which lists every token the wallet has traded with its realized result (from sales) and unrealized result (tokens still held, at today's price). Hindsight reads up to ${n("pnlPages")} pages of 300 tokens. SOL, staked SOL and stablecoins are left out because they are what a wallet trades <i>with</i>; they are listed under the headline, with CoinGecko's wallet-wide figure that includes them. A token "ended in profit" when realized plus unrealized is above zero.</p>
  <h2>Which positions are studied</h2>
  <p>The ${n("positions")} tokens the wallet put the most money into (total USD spent on buys). That is where the wallet's money actually went, so it says the most about how the trading went. Tokens that only arrived by airdrop or transfer have no money put in and are not picked.</p>
  <h2>Against simply holding SOL</h2>
  <dl class="method">
    <dt>Your trades</dt><dd>Every buy and sell of the token, from CoinGecko's wallet-trades endpoint. The result is what the sales brought in plus any tokens bought and not sold, valued at today's daily price (whether they are still in this wallet or were moved elsewhere).</dd>
    <dt>Same money in SOL</dt><dd>Each buy's USD instead buys SOL at CoinGecko's daily SOL price for that date. Each time the wallet sold a share of the tokens it held (say 40%), the SOL side sells the same share of its SOL on the same date. Whatever SOL is left is valued at today's SOL price. Both sides are therefore exposed for the same days, and the comparison is like for like.</dd>
    <dt>Sales of transferred tokens</dt><dd>If a wallet sells more of a token than its own buys (the rest arrived by transfer), only the part of each sale covered by its buys is counted, on both sides.</dd>
    <dt>Left out</dt><dd>Trades CoinGecko marks as anomalous. Positions where not every buy and sell could be found are shown with a * and kept out of the totals.</dd>
  </dl>
  <h2>Reading trades</h2>
  <p>CoinGecko returns a wallet's trades at most 30 days at a time. Hindsight starts three days before the token's first daily price and reads forward month by month, stopping as soon as it has found every buy and sell the profit-and-loss endpoint counts. To keep the cost down it reads at most ${n("windowsPerToken")} months per token (plus ${n("windowsBefore")} earlier months if buys are still missing), ${n("pagesPerWindow")} pages of 300 trades per month, ${n("tradeCalls")} trade requests per analysis, and gives up on a token after ${n("emptyWindowsToGiveUp")} months with no trades at all.</p>
  <h2>Timing</h2>
  <p>Daily prices come from CoinGecko's market chart when the token is listed on CoinGecko, otherwise from the daily candles of its main on-chain pool (closing price). The later peak is the highest daily price from the first buy to today. The average sell price is CoinGecko's own figure for the wallet. Daily prices miss moves inside a day, so a sale can land above the highest daily price.</p>
  <h2>Warning signs and records</h2>
  <p>For each token: AVOID.NET's page and trust score (0-100) if AVOID.NET has one, found by token address. The warning signs are AVOID Sentinel's measured signs, using only the prices up to the day before the wallet's first buy. Their thresholds and rates come from <a href="https://long-tail-ledger-production.up.railway.app/" rel="noopener">Long Tail Ledger</a>'s study of past Solana meme tokens. The holder-count sign is not shown because holder history before a past date is not available. Each token links to its <a href="https://avoid-sentinel-production.up.railway.app/" rel="noopener">Sentinel</a> brief for today.</p>
  <h2>What one analysis costs</h2>
  <p>Profit and loss: 1 request per page. SOL prices: 1 request. Per position: 1 token-info request, 1 price-history request, and 1 trades request per month read (fewer when the wallet traded the token soon after launch). Each result shows how many requests it made. Token and SOL prices are reused for up to a few hours; a finished analysis is kept in memory for ${n("resultMinutes")} minutes. Each visitor can run ${n("analysesPerIpPerHour")} analyses an hour.</p>
  <h2>CoinGecko endpoints used</h2>
  <ul>
    <li><code>/onchain/wallets/{wallet}/pnl</code>: profit and loss per token</li>
    <li><code>/onchain/networks/solana/wallets/{wallet}/trades</code> with <code>token</code>, <code>from</code>, <code>to</code>: buys and sells</li>
    <li><code>/onchain/networks/solana/tokens/{token}/info</code>: whether the token is listed on CoinGecko</li>
    <li><code>/coins/{id}/market_chart</code>: daily prices for listed tokens and for SOL</li>
    <li><code>/onchain/networks/solana/tokens/{token}/ohlcv/day</code>: daily candles for tokens not listed</li>
  </ul>
  <p>AVOID.NET: <code>/api/v1/lookup</code> and <code>/api/v1/investigations/{slug}</code>.</p>
  <h2>Limits</h2>
  <ul>
    <li>Only Solana, and only trades CoinGecko indexes. Transfers between a person's own wallets are not trades.</li>
    <li>Fees and network costs are not included on either side.</li>
    <li>This is hindsight: it describes what happened, not what anyone should have done or will do next. Not financial advice.</li>
  </ul>
  <h2>Privacy</h2>
  <p>The wallets you look up are not saved to disk or written to logs. A finished analysis stays in the server's memory for ${n("resultMinutes")} minutes so a reload is free, then it is dropped. Only token and SOL price data is cached on disk, and never for more than 24 hours.</p>
  <p>Source: <a href="https://github.com/chadjective/wallet-hindsight" rel="noopener">github.com/chadjective/wallet-hindsight</a> (MIT).</p>`;
  el.dataset.done = "1";
}

// ---------- router ----------
function route() {
  const [path, query] = location.hash.replace(/^#/, "").split("?");
  const view = path === "/how" ? "how" : "home";
  document.querySelectorAll("[data-view]").forEach((s) => (s.hidden = s.dataset.view !== view));
  document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("active", a.dataset.route === view));
  if (view === "home") { const w = new URLSearchParams(query ?? "").get("wallet"); if (w) analyse(w.trim()); }
  if (view === "how") renderHow();
  window.scrollTo(0, 0);
}
$("#demo").setAttribute("href", `#/?wallet=${DEMO}`);
window.addEventListener("hashchange", route);
route();
