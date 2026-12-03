// Wallet Hindsight web client. No framework, no build step.
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
let DEMO = null; // set from /api/health (HINDSIGHT_DEMO_WALLET); no example unless the owner agreed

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
const cls = (v) => (v > 0 ? "gain" : v < 0 ? "loss" : "");
const pctOf = (x) => (x === null || x === undefined ? "—" : Math.round(x * 100) + "%");
const pctMove = (x) => { if (x === null || x === undefined) return "—"; const v = x * 100; return (v >= 0 ? "+" : "") + v.toFixed(Math.abs(v) < 10 || (Math.abs(v) > 99 && Math.abs(v) < 100) ? 1 : 0) + "%"; };
const day = (d) => (d ? new Date(d + "T00:00:00Z").toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }) : "—");
const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const tok = (p) => esc(p.symbol || p.mint.slice(0, 6));

// ---------- receipts ----------
function orderReceipts(a) {
  const byId = new Map(a.receipts.map((r) => [r.id, r]));
  const order = [];
  const add = (id) => { const r = id && byId.get(id); if (r && !order.includes(r)) order.push(r); };
  a.headline.receipts.forEach(add);
  add(a.holdingsReceipt);
  add(a.solNow?.receipt);
  for (const l of a.losses) { l.priceReceipts.forEach(add); l.trades?.receipts.forEach(add); l.signs.forEach((s) => s.receipts.forEach(add)); l.today.forEach((t) => add(t.receipt)); add(l.avoid?.receipt); }
  for (const p of a.positions) { p.priceReceipts.forEach(add); p.trades.receipts.forEach(add); add(p.avoid?.receipt); }
  a.receipts.forEach((r) => add(r.id));
  a.receipts = order;
}
function makeRef(a) {
  const idx = new Map(a.receipts.map((r, i) => [r.id, i + 1]));
  return (ids) => {
    const n = [...new Set((Array.isArray(ids) ? ids : [ids]).map((id) => idx.get(id)).filter(Boolean))].sort((x, y) => x - y);
    if (!n.length) return "";
    const parts = [];
    for (let i = 0; i < n.length; i++) {
      let j = i;
      while (j + 1 < n.length && n[j + 1] === n[j] + 1) j++;
      parts.push(`<a href="#rc-${n[i]}" data-receipt>${j > i ? `${n[i]}–${n[j]}` : n[i]}</a>`);
      i = j;
    }
    const shown = parts.length > 3 ? [...parts.slice(0, 2), `+${parts.length - 2}`] : parts;
    return `<sup class="rc">[${shown.join(",")}]</sup>`;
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
});

const TAG = {
  visible: `<span class="av-tag warning">visible on the day you bought</span>`,
  not_seen: `<span class="av-tag neutral">not seen</span>`,
  cant_check: `<span class="av-tag neutral">can't check</span>`,
};

// ---------- the report ----------
function render(a) {
  orderReceipts(a);
  const ref = makeRef(a);
  const h = a.headline;
  if (a.empty) {
    return `<div class="av-card"><p class="av-label">Nothing to look back on</p><p>CoinGecko has no token trades or holdings on record for this wallet on Solana.${ref(h.receipts)}</p>
      <p class="muted prose">It may be new, hold only SOL, or trade in ways CoinGecko does not index.</p></div>` + receiptsBlock(a);
  }
  let html = "";

  // 1. Headline
  html += `<div class="av-card"><p class="av-label">The headline</p><div class="addr">${esc(a.wallet)} · checked ${when(a.asOf)}</div>
    <div class="av-stats" style="margin-top:12px">
      <div class="av-stat"><div class="num ${cls(h.totalUsd)}">${signed(h.totalUsd)}${ref(h.receipts)}</div><div class="cap">Profit and loss on meme tokens</div><div class="sub">${signed(h.realizedUsd)} realized · ${signed(h.unrealizedUsd)} unrealized</div></div>
      <div class="av-stat"><div class="num">${h.tokensTraded.toLocaleString()}</div><div class="cap">Tokens traded</div><div class="sub">${usd(h.putInUsd)} in · ${usd(h.takenOutUsd)} out</div></div>
      <div class="av-stat"><div class="num">${h.inProfit.toLocaleString()}</div><div class="cap">Ended in profit</div></div>
      <div class="av-stat"><div class="num">${h.inLoss.toLocaleString()}</div><div class="cap">Ended in a loss</div></div>
    </div>
    <p class="faint prose">Figures are CoinGecko's own, shown as given: realized is profit or loss on sales; unrealized is the change in value of tokens still held, at today's price. SOL, staked SOL and stablecoins are left out${h.excluded.length ? ` (${h.excluded.map((x) => esc(x.symbol || x.address.slice(0, 6))).join(", ")})` : ""}; CoinGecko's wallet-wide figure including them is ${signed((h.walletWide.realizedUsd ?? 0) + (h.walletWide.unrealizedUsd ?? 0))}.${h.partial ? ` This wallet has traded ${h.walletWide.totalTokens?.toLocaleString()} tokens; counts cover the first ${h.tokensRead.toLocaleString()}.` : ""}</p></div>`;

  // 2. Per token, losers first
  const losers = a.tokens.filter((t) => t.totalUsd < 0), winners = a.tokens.filter((t) => t.totalUsd >= 0);
  const row = (t) => `<div class="av-row ${t.totalUsd < 0 ? "critical" : "ok"}"><span class="row-main"><span class="row-sym">${tok(t)}</span> <span class="faint">${esc(t.name || "")}</span></span><span class="row-fig ${cls(t.totalUsd)}">${signed(t.totalUsd)}${ref(t.receipt)}</span><span class="row-sub">${signed(t.realizedUsd)} realized · ${t.unrealizedUsd === null ? "nothing held" : signed(t.unrealizedUsd) + " unrealized"} · ${usd(t.buyUsd)} put in</span></div>`;
  html += `<div class="av-card"><p class="av-label">Profit and loss per token · losses first</p>`;
  if (losers.length) {
    html += `<div class="av-rows">${losers.slice(0, 15).map(row).join("")}</div>`;
    if (losers.length > 15) html += `<details class="more"><summary>${losers.length - 15} more losses</summary><div class="av-rows">${losers.slice(15).map(row).join("")}</div></details>`;
  } else html += `<p class="muted">No token ended in a loss.</p>`;
  if (winners.length) html += `<details class="more"><summary>${winners.length} token${winners.length > 1 ? "s" : ""} ended in profit or even</summary><div class="av-rows">${winners.slice().reverse().map(row).join("")}</div></details>`;
  if (a.tokensListedCapped) html += `<p class="faint">Only the first ${a.tokens.length} tokens are listed.</p>`;
  html += `</div>`;

  // 3. Losses: what was visible on the day you bought
  html += `<div class="av-card"><p class="av-label">Your biggest losses · what was visible on the day you bought</p>`;
  const dated = a.losses.filter((l) => l.firstBuy);
  if (!a.losses.length) html += `<p class="muted">No losses to look at.</p>`;
  else {
    html += `<p class="prose muted">The ${a.losses.length} biggest of ${a.lossesTotal} losses, examined in depth. Each sign uses only data dated before the day of the first purchase; a sign without such data is marked "can't check", never counted.</p>`;
    if (dated.length) {
      const pats = a.patterns;
      html += `<div class="av-callout ${pats.some((p) => p.visible > 0) ? "warning" : ""}"><p class="av-label" style="margin:0 0 4px">Repeated signs</p><ul class="pattern-list">${pats.map((p) => `<li class="${p.visible ? "" : "zero"}">${esc(p.sentence)}</li>`).join("")}</ul></div>`;
    }
    for (const l of a.losses) html += lossBlock(l, ref);
  }
  html += `</div>`;

  // 4. Current tokens
  html += `<div class="av-card"><p class="av-label">Your current tokens</p>`;
  if (a.holdings.length) {
    html += `<p class="prose muted">Meme tokens this wallet holds now${ref(a.holdingsReceipt)}. Sentinel checks each against today's warning signs.</p>
      <p><a class="av-btn primary" href="${esc(a.watchUrl)}" target="_blank" rel="noopener">Watch my current tokens in Sentinel</a></p>
      <div class="av-table-wrap"><table class="av-table"><thead><tr><th>Token</th><th class="num">Value now</th><th>Today's status</th></tr></thead><tbody>
      ${a.holdings.map((x) => `<tr><td>${tok(x)}</td><td class="num">${usd(x.valueUsd)}</td><td><a href="${esc(x.sentinelUrl)}" target="_blank" rel="noopener">Sentinel brief</a></td></tr>`).join("")}</tbody></table></div>`;
  } else html += `<p class="muted">This wallet holds no meme tokens now${ref(a.holdingsReceipt)}.</p>`;
  html += `</div>`;

  // 5. Against SOL (secondary)
  html += solBlock(a, ref);

  // 6. Share
  html += `<div class="av-card share-wrap"><p class="av-label">Share it</p><p class="prose muted">The card shows counts and ranges only: no address and no exact amounts.</p>
    <canvas id="card" width="1200" height="630" aria-label="Share card preview"></canvas>
    <div class="share-actions"><button class="av-btn primary" id="dl" type="button">Download image</button><button class="av-btn" id="copy" type="button">Copy text</button><span id="copied" class="faint" aria-live="polite"></span></div>
    <textarea id="share" readonly aria-label="Share text">${esc(a.summaryText)}</textarea></div>`;

  return html + receiptsBlock(a);
}

function lossBlock(l, ref) {
  let h = `<div class="loss-block"><div class="loss-head"><h3>${tok(l)}</h3><span class="loss">${signed(l.totalUsd)}${ref(l.pnlReceipt)}</span>`;
  h += l.firstBuy ? `<span class="muted">first bought ${day(l.firstBuy.day)} (${usd(l.firstBuy.usd)})${ref(l.firstBuy.receipt)}</span>` : "";
  if (l.visibleCount) h += `<span class="av-tag warning">${l.visibleCount} sign${l.visibleCount > 1 ? "s" : ""} visible on the day you bought</span>`;
  h += `</div>`;
  if (l.signs.length) {
    h += `<ul class="signs">${l.signs.map((s) => `<li><div class="sign-name">${esc(s.label)} ${TAG[s.status]}${ref(s.receipts)}</div><div class="sign-detail">${s.status === "visible" ? "This sign was visible on the day you bought. " : ""}${esc(s.detail)}${s.key === "avoid_event" && l.avoidEvents.length ? `<br>${l.avoidEvents.map((e) => `${esc(e.date)}: ${esc(e.event)}${e.source_url ? ` (<a href="${esc(e.source_url)}" target="_blank" rel="noopener">source</a>)` : ""}`).join("<br>")}` : ""}</div></li>`).join("")}</ul>`;
  }
  if (l.after) {
    const m = (x) => (x ? `<b class="${cls(x.vsSol)}">${pctMove(x.vsSol)}</b>` : "—");
    h += `<div class="after"><span class="muted">Price against SOL after the purchase${ref(l.priceReceipts)}:</span><span>7 days ${m(l.after.d7)}</span><span>30 days ${m(l.after.d30)}</span><span>to today ${m(l.after.today)}</span></div>`;
  }
  if (l.today.length) h += `<div class="today-box"><span class="av-tag info">today</span> <span class="faint">Known from today's data only, not counted as a sign at purchase${ref(l.today.map((t) => t.receipt))}</span><ul>${l.today.map((t) => `<li>${esc(t.text)}</li>`).join("")}</ul></div>`;
  for (const n of l.notes) h += `<p class="faint">${esc(n)}</p>`;
  h += `<div class="links">${l.avoid ? `<a href="${esc(l.avoid.url)}" target="_blank" rel="noopener">AVOID.NET page</a>${l.avoid.trustScore !== null ? ` <span class="av-score">${l.avoid.trustScore}<small>/100</small></span>` : ""}` : `<span class="faint">No AVOID.NET page</span>`}<a href="${esc(l.sentinelUrl)}" target="_blank" rel="noopener">Sentinel brief now</a></div></div>`;
  return h;
}

function solBlock(a, ref) {
  const ps = a.positions;
  if (!ps.length) return "";
  let html = `<div class="av-card"><p class="av-label">Against simply holding SOL · biggest positions</p>`;
  if (a.totals) {
    const t = a.totals;
    html += `<p class="big-line">Your trades: <b>${usd(t.yoursUsd)}</b>. Same money in SOL on the same days: <b>${usd(t.solUsd)}</b>${ref(a.solNow ? [a.solNow.receipt] : [])}.</p>
      <p class="prose muted">Across ${t.positionsCompared} of the ${ps.length} positions with the most money put in (${usd(t.spentUsd)}), ${t.positionsAheadOfSol} did better than SOL would have. "Your trades" is what sales brought in plus anything unsold at today's price; the SOL side sells the same share on the same days. <a href="#/how">Method</a>.</p>`;
  } else html += `<p class="muted">— No position could be compared in full.</p>`;
  const comp = ps.filter((p) => p.sol && p.sol.yoursUsd !== null);
  if (comp.length) {
    const max = Math.max(...comp.flatMap((p) => [p.sol.yoursUsd, p.sol.solUsd]), 1);
    html += `<div class="legend"><span><i style="background:var(--c-text-secondary)"></i>Your trades</span><span><i style="background:var(--c-info)"></i>Same money in SOL</span></div><div class="bars" id="bars">`;
    comp.forEach((p, i) => {
      html += `<div class="lbl">${tok(p)}${p.trades.complete ? "" : "*"}</div><div class="pair" data-i="${i}"><div class="bar yours" style="width:${(p.sol.yoursUsd / max) * 100}%"></div><div class="bar sol" style="width:${(p.sol.solUsd / max) * 100}%"></div><div class="row-val">${usd(p.sol.yoursUsd)} vs ${usd(p.sol.solUsd)}</div></div>`;
    });
    html += `<div class="tip" id="tip" hidden></div></div>`;
  }
  html += `<div class="av-table-wrap" style="margin-top:12px"><table class="av-table"><thead><tr><th>Token</th><th class="num">Put in</th><th class="num">Your trades</th><th class="num">In SOL</th><th class="num">Sold at</th></tr></thead><tbody>`;
  for (const p of ps) {
    if (!p.sol || p.sol.yoursUsd === null) { html += `<tr><td>${tok(p)}</td><td class="num">${usd(p.pnl.buyUsd)}${ref(p.pnlReceipt)}</td><td colspan="3" class="muted">— not compared†</td></tr>`; continue; }
    html += `<tr><td>${tok(p)}${p.trades.complete ? "" : "*"}</td><td class="num">${usd(p.sol.spentUsd)}${ref(p.trades.receipts)}</td><td class="num">${usd(p.sol.yoursUsd)}${ref([...p.trades.receipts, ...p.priceReceipts])}</td><td class="num">${usd(p.sol.solUsd)}${ref([a.solNow?.receipt])}</td><td class="num">${p.pnl.sellCount && p.timing ? pctOf(p.timing.sellShareOfPeak) + " of peak" : "—"}${ref(p.priceReceipts)}</td></tr>`;
  }
  html += `</tbody></table></div>`;
  const notes = ps.filter((p) => !p.trades.complete || !p.sol).map((p) => `${tok(p)}: ${esc(p.notes[0] || "not enough data.")}`);
  if (notes.length) html += `<p class="faint">* / † ${notes.join(" ")}</p>`;
  html += `<p class="faint">"Sold at" is CoinGecko's average sell price against the highest daily price after the first buy; daily prices miss moves within a day.</p></div>`;
  return html;
}

function receiptsBlock(a) {
  let h = `<details class="receipts av-card"><summary>${a.receipts.length} receipts · ${a.cost.coingeckoCalls} new CoinGecko requests${a.cost.coingeckoFromCache ? `, ${a.cost.coingeckoFromCache} reused` : ""} · ${a.cost.seconds}s</summary><ol>`;
  a.receipts.forEach((r, i) => (h += `<li id="rc-${i + 1}">${esc(r.source)} · ${esc(r.endpoint)} · ${esc(r.fetchedAt)}<br>${esc(r.url)}<br>sha256 ${esc(r.bodySha256)}</li>`));
  return h + `</ol></details><p class="faint">Data provided by <a href="https://www.coingecko.com/en/api">CoinGecko</a>. Not financial advice.</p>`;
}

// ---------- share card (canvas → PNG): counts and ranges only ----------
async function drawCard(a) {
  const c = $("#card");
  if (!c) return;
  try { await document.fonts.ready; } catch { /* fonts optional */ }
  const g = c.getContext("2d");
  const W = c.width, H = c.height;
  g.fillStyle = "#0a0a0a"; g.fillRect(0, 0, W, H);
  g.fillStyle = "rgba(255,255,255,0.05)";
  for (let x = 11; x < W; x += 22) for (let y = 11; y < H; y += 22) g.fillRect(x, y, 2, 2);
  g.strokeStyle = "#52525b"; g.setLineDash([8, 6]); g.lineWidth = 2; g.strokeRect(30, 30, W - 60, H - 60); g.setLineDash([]);
  const mono = (size, weight = 500) => `${weight} ${size}px "Geist Mono", ui-monospace, Menlo, monospace`;
  g.font = mono(22, 600);
  g.fillStyle = "#f4f4f5"; g.fillText("AVOID.NET", 70, 92);
  g.fillStyle = "#8b8b93"; g.fillText(" / ", 70 + g.measureText("AVOID.NET").width, 92);
  g.fillStyle = "#d4d4d8"; g.fillText("WALLET HINDSIGHT", 70 + g.measureText("AVOID.NET / ").width, 92);
  const lines = a.share.lines.filter((l) => !/^Data by CoinGecko/.test(l));
  const wrap = (text, x, y, max, lh) => {
    let line = "";
    for (const w of text.split(" ")) {
      const t = line ? line + " " + w : w;
      if (g.measureText(t).width > max && line) { g.fillText(line, x, y); y += lh; line = w; } else line = t;
    }
    g.fillText(line, x, y); return y + lh;
  };
  g.fillStyle = "#f4f4f5"; g.font = mono(44, 600);
  let y = wrap(lines[0] || "", 70, 170, W - 140, 54);
  g.font = mono(26, 400);
  for (const l of lines.slice(1)) { g.fillStyle = /already|AVOID\.NET (had|already)/.test(l) ? "#f59e0b" : "#d4d4d8"; y = wrap(l, 70, y + 16, W - 140, 36); }
  g.fillStyle = "#a1a1aa"; g.font = mono(20, 400);
  g.fillText("Data by CoinGecko API · wallet-hindsight-production.up.railway.app", 70, H - 64);
}

function wire(a) {
  drawCard(a);
  $("#dl")?.addEventListener("click", () => {
    const link = document.createElement("a");
    link.download = "wallet-hindsight.png";
    link.href = $("#card").toDataURL("image/png");
    link.click();
  });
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
    tip.innerHTML = `<b>${tok(p)}</b><br>Put in ${usd(p.sol.spentUsd)}<br>Your trades ${usd(p.sol.yoursUsd)}<br>Same money in SOL ${usd(p.sol.solUsd)}<br><span class="${cls(d)}">${signed(d)}</span> against SOL`;
    tip.hidden = false;
    const box = bars.getBoundingClientRect();
    tip.style.left = Math.max(0, Math.min(e.clientX - box.left + 12, box.width - 200)) + "px";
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
  let delay = 1000;
  try {
    for (;;) {
      const r = await fetch(`/api/analysis?wallet=${encodeURIComponent(wallet)}`);
      const body = await r.json().catch(() => ({}));
      if (ticket !== current) return;
      if (r.status === 200 && body.status === "done") { out.innerHTML = render(body.analysis); wire(body.analysis); return; }
      if (r.status !== 202) throw new Error(body.error || `Request failed (${r.status})`);
      const secs = Math.round((Date.now() - started) / 1000);
      out.innerHTML = `<div class="av-card progress"><span class="spinner" aria-hidden="true"></span><div><div>${esc(body.progress || "Working…")}</div><div class="faint">${secs}s so far · usually under 30 seconds</div></div></div>`;
      await new Promise((res) => setTimeout(res, delay));
      delay = Math.min(delay * 1.15, 2500);
      if (Date.now() - started > 3 * 60_000) throw new Error("This is taking too long. Try again in a few minutes.");
    }
  } catch (err) {
    if (ticket === current) out.innerHTML = `<p class="error">${esc(err.message)}</p>`;
  } finally {
    if (ticket === current) btn.disabled = false;
  }
}
$("#form").addEventListener("submit", (e) => { e.preventDefault(); location.hash = `#/?wallet=${encodeURIComponent($("#wallet").value.trim())}`; });

// Phantom: read-only. Only the public address is requested; nothing is ever signed.
$("#connect").addEventListener("click", async () => {
  const note = $("#wallet-note");
  const provider = window.phantom?.solana ?? window.solana;
  if (!provider?.isPhantom) { note.innerHTML = `Phantom was not found in this browser. <a href="https://phantom.app/" target="_blank" rel="noopener">Get Phantom</a>, or paste an address.`; return; }
  try {
    const { publicKey } = await provider.connect();
    location.hash = `#/?wallet=${encodeURIComponent(publicKey.toString())}`;
  } catch (err) { note.textContent = err?.message || "Could not connect."; }
});

// ---------- How it works (limits come from the server, not typed here) ----------
async function renderHow() {
  const el = $("#how-body");
  if (el.dataset.done) return;
  let L = null;
  try { const h = await (await fetch("/api/health")).json(); L = h.limits; } catch { /* shown as — */ }
  const n = (k) => (L && L[k] !== undefined ? String(L[k]) : "—");
  el.innerHTML = `
  <h2>Profit and loss, losses first</h2>
  <p>From CoinGecko's wallet profit-and-loss endpoint, shown as given: realized profit or loss on sales and unrealized change on tokens still held, per token, worst first. Hindsight reads up to ${n("pnlPages")} pages of 300 tokens and lists up to ${n("tokensListed")}. SOL, staked SOL and stablecoins are left out (they are what a wallet trades <i>with</i>) and named under the headline.</p>
  <h2>What was visible on the day you bought</h2>
  <p>The ${n("losses")} biggest losses are examined in depth. The day of the first purchase comes from CoinGecko's wallet-trades endpoint. Each sign uses only data dated <b>before</b> that day (up to the day before). When no such data exists, the sign is marked "can't check" and is never counted.</p>
  <dl>
    <dt>Holder count falling</dt><dd>Change in holders over the 14 days before (CoinGecko holders chart). Fires at Sentinel's measured threshold for this sign. CoinGecko's holder history does not reach back to every token's launch.</dd>
    <dt>Price already falling against SOL</dt><dd>Price move minus SOL's move over the 14 days before, from daily prices. Fires at Sentinel's measured threshold.</dd>
    <dt>Liquidity being pulled</dt><dd>Liquidity removed against added in the 30 days before, in the pool of the first buy (CoinGecko liquidity events). These exist only from 24 June 2026 and only for some exchanges; otherwise "can't check". No measured threshold exists, so it counts only when more was removed than added.</dd>
    <dt>AVOID.NET recorded an event</dt><dd>An event on the token's AVOID.NET timeline with an exact date in the 30 days before. Events dated only to a month or a year are not counted.</dd>
    <dt>AVOID.NET page already existed</dt><dd>The page's creation date is before the purchase day.</dd>
  </dl>
  <p>Thresholds and their measured rates come from <a href="https://long-tail-ledger-production.up.railway.app/">Long Tail Ledger</a>'s study, the same file Sentinel uses. Also shown: the price against SOL 7 and 30 days after the purchase, and to today. Facts known only from today's data (top-10 share, mint or freeze authority, developer share) are labelled <span class="av-tag info">today</span> and never counted as signs that were there when you bought. The repeated-signs summary counts dated signs only.</p>
  <h2>Against simply holding SOL</h2>
  <p>For the ${n("positions")} positions with the most money put in: each buy's USD instead buys SOL at that date's daily SOL price; each time the wallet sold a share of its tokens, the SOL side sells the same share on the same date; what is left is valued today. Sales of tokens that arrived by transfer count only for the part covered by the wallet's own buys, on both sides. Trades CoinGecko marks as anomalous are left out, and positions where not every trade was found are kept out of the totals.</p>
  <h2>Reading trades</h2>
  <p>CoinGecko returns a wallet's trades at most 30 days at a time. Hindsight reads forward month by month from just before the token's first daily price and stops as soon as it has what it needs: the first buy for a loss, or every buy and sell for a SOL comparison. Caps: ${n("windowsPerToken")} months per token, ${n("pagesPerWindow")} pages of 300 trades per month, ${n("tradeCalls")} trade requests per analysis; a token with no trades in its first ${n("emptyWindowsToGiveUp")} months is read again from two months before the wallet's earliest buy found elsewhere.</p>
  <h2>Cost and speed</h2>
  <p>One analysis: 1 request per PnL page, 1 for holdings, 1 for SOL's prices, and per token studied: token info, price history, holder history, trade months read and, for recent purchases, liquidity events. Each report shows its own count and time. Token and SOL prices are reused for a few hours (never over 24); a finished report stays in memory for ${n("resultMinutes")} minutes; each visitor can run ${n("analysesPerIpPerHour")} an hour.</p>
  <h2>CoinGecko endpoints</h2>
  <ul>
    <li><code>/onchain/wallets/{wallet}/pnl</code> · <code>/onchain/wallets/{wallet}/balances</code></li>
    <li><code>/onchain/networks/solana/wallets/{wallet}/trades</code> (token, from, to)</li>
    <li><code>/onchain/networks/solana/tokens/{token}/info</code> · <code>…/holders_chart</code> · <code>…/ohlcv/day</code></li>
    <li><code>/onchain/networks/solana/pools/{pool}/liquidity_events</code></li>
    <li><code>/coins/{id}/market_chart</code> (listed tokens and SOL)</li>
  </ul>
  <p>AVOID.NET: <code>/api/v1/lookup</code>, <code>/api/v1/investigations/{slug}</code>.</p>
  <h2>Limits and privacy</h2>
  <p>Solana only, and only what CoinGecko indexes. Fees are not counted. It describes what happened; it is not a prediction and not financial advice. Wallets you look up are not written to disk or logs; a report stays in server memory for an hour, then it is dropped. The API key stays on the server. Connecting Phantom only reads your public address.</p>
  <p>Source: <a href="https://github.com/chadjective/wallet-hindsight">github.com/chadjective/wallet-hindsight</a> (MIT).</p>`;
  el.dataset.done = "1";
}

// ---------- router ----------
function route() {
  const [path, query] = location.hash.replace(/^#/, "").split("?");
  const view = path === "/how" ? "how" : "home";
  document.querySelectorAll("[data-view]").forEach((s) => (s.hidden = s.dataset.view !== view));
  document.querySelectorAll(".av-nav a").forEach((a) => a.classList.toggle("active", a.dataset.route === view));
  if (view === "home") { const w = new URLSearchParams(query ?? "").get("wallet"); if (w) analyse(w.trim()); }
  if (view === "how") renderHow();
  window.scrollTo(0, 0);
}
fetch("/api/health").then((r) => r.json()).then((h) => {
  DEMO = h.demoWallet && WALLET.test(h.demoWallet) ? h.demoWallet : null;
  if (DEMO) { $("#demo").setAttribute("href", `#/?wallet=${DEMO}`); $("#demo-wrap").hidden = false; }
}).catch(() => {});
window.addEventListener("hashchange", route);
route();
