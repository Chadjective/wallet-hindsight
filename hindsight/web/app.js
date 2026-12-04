// Wallet Hindsight web client. No framework, no build step.
import { initClear } from "./clear.js";
import { tradeFacts, chartWindow, closesFromOhlcv, priceScale, priceText, addDays, BEFORE_DAYS, AFTER_DAYS } from "./trade.js";
import { sentinelBlock, sentinelTradeCard, SENTINEL_NAME } from "./sentinel-replay.js";
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
let DEMO = null; // set from /api/health (HINDSIGHT_DEMO_WALLET); no example unless the owner agreed
// The report on screen, kept in this tab's memory only, so the trade screen can reuse it
// without putting the wallet in the address bar. A reload forgets it.
let lastAnalysis = null;
let reportScroll = 0;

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
  for (const r of a.replay?.rows ?? []) { if (!r) continue; add(r.pnlReceipt); r.priceReceipts.forEach(add); r.holderReceipts.forEach(add); r.tradeReceipts.forEach(add); }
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

  // 1. Headline, with the one-line summary of what the dated signs found.
  const datedLosses = a.losses.filter((l) => l.firstBuy);
  html += `<div class="av-card"><p class="av-label">The headline</p><div class="addr">${esc(a.wallet)} · checked ${when(a.asOf)}</div>
    <div class="av-stats" style="margin-top:12px">
      <div class="av-stat"><div class="num ${cls(h.totalUsd)}">${signed(h.totalUsd)}${ref(h.receipts)}</div><div class="cap">Profit and loss on meme tokens</div><div class="sub">${signed(h.realizedUsd)} realized · ${signed(h.unrealizedUsd)} unrealized</div></div>
      <div class="av-stat"><div class="num">${h.tokensTraded.toLocaleString()}</div><div class="cap">${h.partial ? `Meme tokens in the ${h.tokensRead.toLocaleString()} biggest positions read (of ${h.walletWide.totalTokens?.toLocaleString()} traded)` : "Tokens traded"}</div><div class="sub">${usd(h.putInUsd)} in · ${usd(h.takenOutUsd)} out</div></div>
      <div class="av-stat"><div class="num">${h.inProfit.toLocaleString()} / ${h.inLoss.toLocaleString()}</div><div class="cap">Ended in profit / in a loss</div></div>
    </div>
    ${datedLosses.length ? `<p class="summary-line">${esc(summaryLine(a))}</p>` : ""}
    <details class="more"><summary>What these figures are</summary><p class="faint prose">Figures are CoinGecko's own, shown as given: realized is profit or loss on sales; unrealized is the change in value of tokens still held, at today's price. SOL, staked SOL and stablecoins are left out${h.excluded.length ? ` (${h.excluded.map((x) => esc(x.symbol || x.address.slice(0, 6))).join(", ")})` : ""}; CoinGecko's wallet-wide figure including them is ${signed((h.walletWide.realizedUsd ?? 0) + (h.walletWide.unrealizedUsd ?? 0))}.${h.partial ? ` This wallet has traded ${h.walletWide.totalTokens?.toLocaleString()} tokens; counts cover the ${h.tokensRead.toLocaleString()} with the most money put in, since CoinGecko lists at most 300 per page and Hindsight reads ${h.pagesRead} pages.` : ""}</p></details></div>`;

  // 2. Per token, losers first: one line each, the first few shown.
  const SHOWN = 8;
  const losers = a.tokens.filter((t) => t.totalUsd < 0), winners = a.tokens.filter((t) => t.totalUsd >= 0);
  const row = (t) => `<div class="av-row tight ${t.totalUsd < 0 ? "critical" : "ok"}"><span class="row-main"><span class="row-sym">${tradeLink(a, t.mint, tok(t))}</span> <span class="faint">${t.name && t.name !== t.symbol ? esc(t.name) : ""}</span><span class="row-sub">${signed(t.realizedUsd)} realized · ${t.unrealizedUsd === null ? "nothing held" : signed(t.unrealizedUsd) + " unrealized"} · ${usd(t.buyUsd)} put in</span></span><span class="row-fig ${cls(t.totalUsd)}">${signed(t.totalUsd)}${ref(t.receipt)}</span></div>`;
  html += `<div class="av-card"><p class="av-label">Profit and loss per token · losses first · tap a token for its chart</p>`;
  if (losers.length) {
    html += `<div class="av-rows">${losers.slice(0, SHOWN).map(row).join("")}</div>`;
    if (losers.length > SHOWN) html += `<details class="more"><summary>${losers.length - SHOWN} more losses</summary><div class="av-rows">${losers.slice(SHOWN).map(row).join("")}</div></details>`;
  } else html += `<p class="muted">No token ended in a loss.</p>`;
  if (winners.length) html += `<details class="more"><summary>${winners.length} token${winners.length > 1 ? "s" : ""} ended in profit or even</summary><div class="av-rows">${winners.slice().reverse().map(row).join("")}</div></details>`;
  if (a.tokensListedCapped) html += `<p class="faint">Only the first ${a.tokens.length} tokens are listed.</p>`;
  html += `</div>`;

  // 3. Losses: what was visible on the day you bought
  html += `<div class="av-card"><p class="av-label">Your biggest losses · what was visible on the day you bought</p>`;
  if (!a.losses.length) html += `<p class="muted">No losses to look at.</p>`;
  else {
    html += `<p class="prose muted">The ${a.losses.length} biggest of ${a.lossesTotal} losses. Each sign uses only data dated before the day of the first purchase; without such data it is "can't check" and never counted.</p>`;
    if (datedLosses.length) {
      const pats = a.patterns;
      const seen = pats.filter((p) => p.visible > 0);
      html += `<div class="av-callout ${seen.length ? "warning" : ""}"><p class="av-label" style="margin:0 0 4px">Repeated signs</p>`;
      if (seen.length) html += `<ul class="pattern-list">${seen.map((p) => `<li>${esc(p.sentence)}</li>`).join("")}</ul>`;
      const rest = pats.filter((p) => p.visible === 0);
      if (rest.length) html += `<details class="more"><summary>${seen.length ? `${rest.length} other sign${rest.length > 1 ? "s" : ""}: not seen before any of them` : `No sign was seen before any of them: the ${rest.length} counts`}</summary><ul class="pattern-list">${rest.map((p) => `<li class="zero">${esc(p.sentence)}</li>`).join("")}</ul></details>`;
      html += `</div>`;
    }
    for (const l of a.losses) html += lossBlock(l, ref, a);
  }
  html += `</div>`;

  // 3b. What Sentinel would have told you (a what-if over the biggest losses and wins)
  html += sentinelBlock(a, ref, { esc, usd, signed, day, tradeLink: (mint, label) => tradeLink(a, mint, label), tok });

  // 4. Current tokens
  const holdRow = (x) => `<tr><td>${tok(x)}</td><td class="num">${usd(x.valueUsd)}</td><td><a href="${esc(x.sentinelUrl)}" target="_blank" rel="noopener">Sentinel brief</a></td></tr>`;
  html += `<div class="av-card"><p class="av-label">Your current tokens</p>`;
  if (a.holdings.length) {
    html += `<p class="prose muted">Meme tokens this wallet holds now${ref(a.holdingsReceipt)}. Sentinel checks each against today's warning signs.</p>
      <p><a class="av-btn primary" href="${esc(a.watchUrl)}" target="_blank" rel="noopener">Watch my current tokens in Sentinel</a></p>
      <div class="av-table-wrap"><table class="av-table"><thead><tr><th>Token</th><th class="num">Value now</th><th>Today's status</th></tr></thead><tbody>
      ${a.holdings.slice(0, 8).map(holdRow).join("")}</tbody></table></div>
      ${a.holdings.length > 8 ? `<details class="more"><summary>${a.holdings.length - 8} more current tokens</summary><div class="av-table-wrap"><table class="av-table"><tbody>${a.holdings.slice(8).map(holdRow).join("")}</tbody></table></div></details>` : ""}`;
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

/** The one-line summary under the headline, built only from the dated-sign counts. */
function summaryLine(a) {
  const top = a.patterns.find((p) => p.visible > 0);
  if (top) return top.sentence;
  const checks = a.patterns.reduce((s, p) => s + p.checked, 0), all = a.patterns.reduce((s, p) => s + p.losses, 0);
  const n = a.losses.filter((l) => l.firstBuy).length;
  return `No dated warning sign was visible on the day you bought, across the ${n} biggest loss${n === 1 ? "" : "es"} with a known purchase day; ${all - checks} of ${all} sign checks could not be made.`;
}

const SHORT = { holders_falling: "Holder count", price_vs_sol: "Price vs SOL", liquidity_pulled: "Liquidity", avoid_event: "AVOID.NET event", avoid_page: "AVOID.NET page" };

function lossBlock(l, ref, a) {
  let h = `<div class="loss-block"><div class="loss-head"><h3>${tradeLink(a, l.mint, tok(l))}</h3><span class="loss">${signed(l.totalUsd)}${ref(l.pnlReceipt)}</span>`;
  h += l.firstBuy ? `<span class="muted">first bought ${day(l.firstBuy.day)} (${usd(l.firstBuy.usd)})${ref(l.firstBuy.receipt)}</span>` : "";
  if (l.visibleCount) h += `<span class="av-tag warning">${l.visibleCount} sign${l.visibleCount > 1 ? "s" : ""} visible on the day you bought</span>`;
  h += `</div>`;
  const signLi = (s) => `<li><div class="sign-name">${esc(s.label)} ${TAG[s.status]}${ref(s.receipts)}</div><div class="sign-detail">${s.status === "visible" ? "This sign was visible on the day you bought. " : ""}${esc(s.detail)}${s.key === "avoid_event" && l.avoidEvents.length ? `<br>${l.avoidEvents.map((e) => `${esc(e.date)}: ${esc(e.event)}${e.source_url ? ` (<a href="${esc(e.source_url)}" target="_blank" rel="noopener">source</a>)` : ""}`).join("<br>")}` : ""}</div></li>`;
  const vis = l.signs.filter((s) => s.status === "visible"), other = l.signs.filter((s) => s.status !== "visible");
  if (vis.length) h += `<ul class="signs">${vis.map(signLi).join("")}</ul>`;
  if (other.length) {
    const names = (st) => other.filter((s) => s.status === st).map((s) => SHORT[s.key] ?? s.label);
    const ns = names("not_seen"), cc = names("cant_check");
    h += `<details class="sign-more"><summary>${ns.length ? `<span class="muted">Not seen:</span> ${esc(ns.join(", "))}` : ""}${ns.length && cc.length ? " · " : ""}${cc.length ? `<span class="muted">Can't check:</span> ${esc(cc.join(", "))}` : ""}</summary><ul class="signs">${other.map(signLi).join("")}</ul></details>`;
  }
  if (l.after) {
    const m = (x) => (x ? `<b class="${cls(x.vsSol)}">${pctMove(x.vsSol)}</b>` : "—");
    const none = [l.after.d7, l.after.d30, l.after.today].every((x) => !x || x.vsSol === null);
    h += none
      ? `<div class="after"><span class="muted">Price against SOL after the purchase${ref(l.priceReceipts)}:</span><span>— (not enough daily prices)</span></div>`
      : `<div class="after"><span class="muted">Price against SOL after the purchase${ref(l.priceReceipts)}:</span><span>7 days ${m(l.after.d7)}</span><span>30 days ${m(l.after.d30)}</span><span>to today ${m(l.after.today)}</span></div>`;
  }
  if (l.today.length) h += `<p class="today-line"><span class="av-tag info">today</span> ${l.today.map((t) => esc(t.text)).join(" ")}${ref(l.today.map((t) => t.receipt))} <span class="faint">(today's data only; not counted as a sign at purchase)</span></p>`;
  for (const n of l.notes) h += `<p class="faint">${esc(n)}</p>`;
  h += `<div class="links">${l.avoid ? `<a href="${esc(l.avoid.url)}" target="_blank" rel="noopener">AVOID.NET page</a>${l.avoid.trustScore !== null ? ` <span class="av-score">${l.avoid.trustScore}<small>/100</small></span>` : ""}` : `<span class="faint">No AVOID.NET page</span>`}${tradeLinkText(a, l.mint)}<a href="${esc(l.sentinelUrl)}" target="_blank" rel="noopener">Sentinel brief now</a></div></div>`;
  return h;
}
const tradeLinkText = (a, mint) => (a.tokens.some((t) => t.mint === mint) ? `<a href="#/trade/${esc(mint)}">Price chart</a>` : "");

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
    html += `<tr><td>${tradeLink(a, p.mint, tok(p))}${p.trades.complete ? "" : "*"}</td><td class="num">${usd(p.sol.spentUsd)}${ref(p.trades.receipts)}</td><td class="num">${usd(p.sol.yoursUsd)}${ref([...p.trades.receipts, ...p.priceReceipts])}</td><td class="num">${usd(p.sol.solUsd)}${ref([a.solNow?.receipt])}</td><td class="num">${p.pnl.sellCount && p.timing ? pctOf(p.timing.sellShareOfPeak) + " of peak" : "—"}${ref(p.priceReceipts)}</td></tr>`;
  }
  html += `</tbody></table></div>`;
  const notes = ps.filter((p) => !p.trades.complete || !p.sol).map((p) => `${tok(p)}: ${esc(p.notes[0] || "not enough data.")}`);
  if (notes.length) html += `<p class="faint">* / † ${notes.join(" ")}</p>`;
  html += `<p class="faint">"Sold at" is CoinGecko's average sell price against the highest daily price after the first buy; daily prices miss moves within a day.</p></div>`;
  return html;
}

function receiptsBlock(a) {
  const rc = a.cost.replay;
  const replayCost = rc ? ` (${rc.coingeckoCalls} new${rc.coingeckoFromCache ? `, ${rc.coingeckoFromCache} reused` : ""} for ${SENTINEL_NAME}, ${rc.tradeCalls} of them trade requests)` : "";
  let h = `<details class="receipts av-card"><summary>${a.receipts.length} receipts · ${a.cost.coingeckoCalls} new CoinGecko requests${a.cost.coingeckoFromCache ? `, ${a.cost.coingeckoFromCache} reused` : ""}${replayCost} · ${a.cost.seconds}s</summary><ol>`;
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

function showReport() {
  $("#out").innerHTML = render(lastAnalysis);
  wire(lastAnalysis);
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
      if (r.status === 200 && body.status === "done") { lastAnalysis = body.analysis; showReport(); return; }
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
  <h2>What Sentinel would have told you</h2>
  <p>For the ${n("losses")} biggest losses and the ${n("wins")} biggest wins (by size of the result), Hindsight replays <a href="https://avoid-sentinel-production.up.railway.app/">AVOID Sentinel</a>'s three measured rules on every day from the first buy to the last sell, or to today if the token is still held. Each day's check uses only data up to that day: the price, SOL's price and the holder counts are cut at that day first, so a later peak or a later crash can never make a rule fire earlier.</p>
  <dl>
    <dt>Price move against SOL over 14 days</dt><dd>The token's move minus SOL's move over the 14 days to that day.</dd>
    <dt>Price compared with its highest so far</dt><dd>That day's price against the highest daily price up to that day. As in Sentinel, it does not fire once the price is already 90% or more below its peak (a warning there would be late).</dd>
    <dt>Holder count change over 14 days</dt><dd>From CoinGecko's holder history, which is often weekly and does not reach back to every launch.</dd>
  </dl>
  <p>The thresholds are the ones in Sentinel's file. Days when, by the wallet's trades, nothing was held are skipped. A position is "couldn't check" when there is no buy or no daily price, or when the rules could be checked on fewer than half the days held; otherwise, with no rule fired, it is "no warning while you held it".</p>
  <p><b>The what-if is simplified.</b> On the first warning day, everything held is sold at that day's daily close: result = money from sells up to that day + tokens held × that close − money spent on buys up to that day. It ignores fees, slippage, price impact and any trades after that day. The amount held is estimated from the wallet's trades, and only when every buy and sell CoinGecko counts was found; otherwise it says the amount can't be estimated. The what-if is set against CoinGecko's actual result for the token.</p>
  <p>The summary counts both sides the same way: warnings followed by a further fall (the close at the end of the holding window below the warning day's close) and warnings on tokens that went on to rise, plus, in dollars, the what-ifs that came out ahead and those that would have given up gains. It reuses the prices, trades and holder history already read for the report; the extra requests (finishing the trade history of losses, reading new wins: token info, prices, holder history and up to ${n("replayTradeCalls")} trade requests) are shown in the report's cost line.</p>
  <h2>Against simply holding SOL</h2>
  <p>For the ${n("positions")} positions with the most money put in: each buy's USD instead buys SOL at that date's daily SOL price; each time the wallet sold a share of its tokens, the SOL side sells the same share on the same date; what is left is valued today. Sales of tokens that arrived by transfer count only for the part covered by the wallet's own buys, on both sides. Trades CoinGecko marks as anomalous are left out, and positions where not every trade was found are kept out of the totals.</p>
  <h2>Trade chart</h2>
  <p>Tap a token in the report to see its daily price over the time you held it, from CoinGecko's on-chain daily candles (or those of the pool where you first bought, when the token's own history starts later). The dashed line is your average buy price from CoinGecko's profit and loss. Red marks are the dated signs that were visible on the day you bought, placed on the last day of the data each one uses. The chart reuses the report already open in your tab, so your wallet is not put in the address bar.</p>
  <h2>Clear dead tokens</h2>
  <p>Each token account holds a small SOL deposit. With Phantom connected, Hindsight lists accounts whose whole balance is worth under $0.01 by CoinGecko's price (empty accounts count as $0); tokens without a price are shown as "value unknown, not included" and never offered. You tick the ones to clear. The page builds a transaction with only "burn" and "close account" instructions from Solana's token programs, for your own accounts, with the deposit going back to your wallet: nothing goes to us or anyone else, and there is no fee to us. It checks the transaction, simulates it on the Solana network and shows how much SOL comes back before Phantom asks you to approve. <b>Burning is permanent.</b></p>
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
    <li><code>/onchain/networks/solana/pools/{pool}/ohlcv/day</code> (trade chart) · <code>/onchain/simple/networks/solana/token_price/{tokens}</code> (clear dead tokens)</li>
  </ul>
  <p>AVOID.NET: <code>/api/v1/lookup</code>, <code>/api/v1/investigations/{slug}</code>.</p>
  <h2>Limits and privacy</h2>
  <p>Solana only, and only what CoinGecko indexes. Fees are not counted. It describes what happened; it is not a prediction and not financial advice. Wallets you look up are not written to disk or logs; a report stays in server memory for an hour, then it is dropped. The API key stays on the server. Connecting Phantom for a report only reads your public address; only Clear dead tokens asks for a signature, after a simulation.</p>
  <p>Source: <a href="https://github.com/chadjective/wallet-hindsight">github.com/chadjective/wallet-hindsight</a> (MIT).</p>`;
  el.dataset.done = "1";
}

// ---------- trade detail (#/trade/<mint>): reuses the report in memory ----------
const tradeLink = (a, mint, label) => (a.tokens.some((t) => t.mint === mint) ? `<a class="tok-link" href="#/trade/${esc(mint)}">${label}</a>` : label);

let chartState = null;
async function renderTrade(mint) {
  const el = $("#trade-body");
  const a = lastAnalysis;
  if (!a) {
    el.innerHTML = `<div class="av-card"><p class="av-label">Trade detail</p><p>This screen uses the report open in this tab, and the report is not kept anywhere else. Open your report again, then pick a token.</p><p><a class="av-btn" href="#/">Look back →</a></p></div>`;
    return;
  }
  const f = tradeFacts(a, mint);
  if (!f) { el.innerHTML = `<div class="av-card"><p>This token is not in the report on screen.</p><p><a href="#/" data-back>← Back to the report</a></p></div>`; return; }
  const ids = new Set();
  const want = (x) => (Array.isArray(x) ? x : [x]).forEach((id) => id && ids.add(id));
  if (f.row) want(f.row.receipt);
  if (f.loss) { want(f.loss.pnlReceipt); want(f.loss.firstBuy?.receipt); f.loss.signs.forEach((s) => want(s.receipts)); }
  if (f.position) { want(f.position.pnlReceipt); want(f.position.trades.receipts); }
  if (f.sentinel) { want(f.sentinel.pnlReceipt); want(f.sentinel.priceReceipts); want(f.sentinel.holderReceipts); want(f.sentinel.tradeReceipts); }
  const name = `${esc(f.symbol || mint.slice(0, 6))}${f.name && f.name !== f.symbol ? ` <span class="faint">${esc(f.name)}</span>` : ""}`;
  el.innerHTML = `<p><a href="#/" data-back>← Back to the report</a></p>
    <h1 class="trade-title">${name}</h1>
    <div class="av-card"><p class="av-label">Price while you held it</p><div id="chart-box"><div class="progress"><span class="spinner" aria-hidden="true"></span><div>Reading daily prices…</div></div></div></div>
    <div id="trade-rest"></div>`;
  window.scrollTo(0, 0);

  let chart = null, err = null;
  try {
    const q = (f.firstBuyDay ? `&from=${addDays(f.firstBuyDay, -BEFORE_DAYS)}` : "")
      + (f.firstBuyDay && !f.stillHeld && f.lastTradeDay ? `&to=${addDays(f.lastTradeDay, AFTER_DAYS)}` : "")
      + (f.firstBuyPool ? `&pool=${encodeURIComponent(f.firstBuyPool)}` : "");
    const r = await fetch(`/api/chart?mint=${encodeURIComponent(mint)}${q}`);
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || `Request failed (${r.status})`);
    chart = body;
  } catch (e) { err = e.message; }
  if (lastAnalysis !== a || !location.hash.startsWith(`#/trade/${mint}`)) return;

  // Local receipt numbering for this screen: the report's receipts used here, then the chart's.
  const byId = new Map(a.receipts.map((r) => [r.id, r]));
  const local = [...ids].map((id) => byId.get(id)).filter(Boolean);
  for (const r of chart?.receipts ?? []) if (!local.some((x) => x.id === r.id)) local.push(r);
  const ref = makeRef({ receipts: local });
  const chartIds = (chart?.receipts ?? []).map((r) => r.id);

  const points = closesFromOhlcv(chart?.ohlcv);
  const win = points.length ? chartWindow(points, f) : null;
  const box = $("#chart-box");
  if (!win) {
    box.innerHTML = `<p class="muted">— ${esc(err || "CoinGecko has no daily prices for this token.")}</p>`;
    chartState = null;
  } else {
    chartState = { f, win, ref, chartIds, source: chart.source };
    box.innerHTML = chartShell(f, win, ref, chartIds);
    drawChart();
  }

  // Facts about this trade, all from the report.
  const p = f.loss?.pnl ?? f.position?.pnl ?? null;
  const row = f.row;
  let h = "";
  h += `<div class="av-card"><p class="av-label">This token in your wallet</p><dl class="facts">`;
  const fact = (k, v) => (h += `<div><dt>${k}</dt><dd>${v}</dd></div>`);
  if (row) fact("Result", `<span class="${cls(row.totalUsd)}">${signed(row.totalUsd)}</span>${ref(row.receipt)} <span class="faint">(${signed(row.realizedUsd)} on sales · ${row.unrealizedUsd === null ? "nothing held" : signed(row.unrealizedUsd) + " on tokens still held"})</span>`);
  if (row) fact("Money put in", `${usd(row.buyUsd)} over ${row.buyCount} buy${row.buyCount === 1 ? "" : "s"}, ${row.sellCount} sell${row.sellCount === 1 ? "" : "s"}${ref(row.receipt)}`);
  fact("Your average buy price", `${priceText(f.avgBuyPriceUsd)}${ref(row?.receipt ?? f.loss?.pnlReceipt ?? f.position?.pnlReceipt)}`);
  if (p && p.sellCount > 0) fact("Your average sell price", `${priceText(p.avgSellPriceUsd)}${ref(f.loss?.pnlReceipt ?? f.position?.pnlReceipt)}`);
  fact("First buy", f.firstBuyDay ? `${day(f.firstBuyDay)}${f.loss?.firstBuy ? ` (${usd(f.loss.firstBuy.usd)})${ref(f.loss.firstBuy.receipt)}` : ref(f.position?.trades.receipts ?? [])}` : `— <span class="faint">The purchase day is read only for the ${a.limits.losses} biggest losses and ${a.limits.positions} biggest positions.</span>`);
  fact("Held until", !f.firstBuyDay ? "—" : f.stillHeld ? "Still held today" : f.lastTradeDay ? `${day(f.lastTradeDay)} (last trade found)` : `— <span class="faint">Only trades up to the first buy were read for this token.</span>`);
  h += `</dl></div>`;

  h += `<div class="av-card"><p class="av-label">Warning signs, dated</p>`;
  if (!f.signsChecked) h += `<p class="muted">${f.loss ? "The purchase day is unknown, so no sign could be dated." : `Signs are dated only for the ${a.limits.losses} biggest losses; this token is not one of them.`}</p>`;
  else if (!f.marks.length) h += `<p class="muted">None of the dated signs was visible on the day you bought.${ref(f.loss.signs.flatMap((s) => s.receipts))}</p>`;
  else {
    h += `<p class="prose muted">Each sign is placed on the last day of the data it uses, before the day you bought.</p><div class="av-rows">`;
    for (const m of f.marks) h += `<div class="av-row critical"><span class="mark-n" aria-hidden="true">${m.n}</span><span class="row-main"><b>${esc(m.label)}</b>${ref(m.receipts)}<span class="row-sub">${day(m.day)} · ${esc(m.detail)}${m.sourceUrl ? ` (<a href="${esc(m.sourceUrl)}" target="_blank" rel="noopener">source</a>)` : ""}</span></span></div>`;
    h += `</div>`;
    if (win?.hiddenMarks.length) h += `<p class="faint">Not drawn (outside the chart's dates): ${win.hiddenMarks.map((m) => `${m.n} (${day(m.day)})`).join(", ")}.</p>`;
  }
  if (f.loss) {
    const other = f.loss.signs.filter((s) => s.status !== "visible");
    if (other.length) h += `<details class="more"><summary>${other.length} other sign${other.length > 1 ? "s" : ""}: not seen or can't check</summary><ul class="signs">${other.map((s) => `<li><div class="sign-name">${esc(s.label)} ${TAG[s.status]}${ref(s.receipts)}</div><div class="sign-detail">${esc(s.detail)}</div></li>`).join("")}</ul></details>`;
  }
  h += `</div>`;
  h += sentinelTradeCard(f, a, ref, { esc, usd, signed, day, priceText, shown: !!win?.sentinelShown });
  const avoid = f.loss?.avoid ?? f.position?.avoid ?? null;
  h += `<div class="links trade-links">${avoid ? `<a href="${esc(avoid.url)}" target="_blank" rel="noopener">AVOID.NET page</a>` : ""}<a href="https://avoid-sentinel-production.up.railway.app/#/?mint=${esc(mint)}" target="_blank" rel="noopener">Sentinel brief now</a></div>`;
  h += `<details class="receipts av-card"><summary>${local.length} receipts for this screen</summary><ol>${local.map((r, i) => `<li id="rc-${i + 1}">${esc(r.source)} · ${esc(r.endpoint)} · ${esc(r.fetchedAt)}<br>${esc(r.url)}<br>sha256 ${esc(r.bodySha256)}</li>`).join("")}</ol></details>`;
  $("#trade-rest").innerHTML = h;
}

function chartShell(f, win, ref, chartIds) {
  const fromTo = `${day(win.from)} to ${day(win.to)}`;
  return `<div class="legend chart-legend" aria-hidden="true">
      <span><i class="lg-line"></i>Daily closing price</span>
      ${f.avgBuyPriceUsd ? `<span><i class="lg-dash"></i>Your average buy price</span>` : ""}
      ${win.holdFrom ? `<span><i class="lg-band"></i>While you held it</span>` : ""}
      ${win.shownMarks.length ? `<span><i class="lg-mark"></i>Sign visible on the day you bought (numbered)</span>` : ""}
      ${win.sentinelShown ? `<span><i class="lg-sentinel"></i>${SENTINEL_NAME}: first warning while you held it</span>` : ""}
    </div>
    <div class="chart-wrap" id="chart-wrap"><svg id="chart" role="img" aria-label="Daily closing price of ${esc(f.symbol || "the token")} in US dollars, ${fromTo}"></svg><div class="tip" id="ctip" hidden></div></div>
    <p class="faint">Price in US dollars, one point per day (CoinGecko on-chain daily candles${chartState?.source === "pool" ? " from the pool of your first buy" : ""}${ref(chartIds)}), ${fromTo}.${win.holdFrom && win.holdFrom < win.from ? ` CoinGecko's daily prices start on ${day(win.from)}, after your first buy on ${day(win.holdFrom)}, so the first buy is not on the chart.` : ""} <span id="scale-note"></span></p>
    <details class="more"><summary>Show the daily prices as a table</summary><div class="av-table-wrap price-table"><table class="av-table"><thead><tr><th>Day</th><th class="num">Closing price</th></tr></thead><tbody>${win.points.slice().reverse().map((p) => `<tr><td>${day(p.day)}</td><td class="num">${priceText(p.close)}</td></tr>`).join("")}</tbody></table></div></details>`;
}

const svgEl = (tag, attrs, text) => `<${tag} ${Object.entries(attrs).map(([k, v]) => `${k}="${v}"`).join(" ")}>${text ?? ""}</${tag}>`;
function drawChart() {
  const svg = $("#chart"), wrap = $("#chart-wrap");
  if (!svg || !chartState) return;
  const { f, win } = chartState;
  const W = Math.max(280, Math.round(wrap.clientWidth)), narrow = W < 520;
  const H = narrow ? 250 : 320;
  const m = { l: narrow ? 58 : 70, r: 10, t: 26, b: 26 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const pts = win.points;
  const sc = priceScale([...pts.map((p) => p.close), ...(f.avgBuyPriceUsd ? [f.avgBuyPriceUsd] : [])]);
  const t0 = Date.parse(win.from), t1 = Date.parse(win.to);
  const x = (d) => m.l + (t1 === t0 ? iw / 2 : ((Date.parse(d) - t0) / (t1 - t0)) * iw);
  const y = (v) => m.t + ih - sc.y(v) * ih;
  let g = "";
  // Gridlines and price labels (greyscale structure).
  for (const t of sc.ticks) g += svgEl("line", { x1: m.l, x2: W - m.r, y1: y(t).toFixed(1), y2: y(t).toFixed(1), class: "c-grid" }) + svgEl("text", { x: m.l - 6, y: (y(t) + 4).toFixed(1), class: "c-axis", "text-anchor": "end" }, esc(priceText(t)));
  // Date labels.
  const n = narrow ? 3 : 5;
  for (let i = 0; i < n; i++) {
    const d = new Date(t0 + ((t1 - t0) * i) / (n - 1)).toISOString().slice(0, 10);
    const lbl = new Date(d + "T00:00:00Z").toLocaleDateString(undefined, { month: "short", year: "numeric", day: narrow ? undefined : "numeric", timeZone: "UTC" });
    g += svgEl("text", { x: x(d).toFixed(1), y: H - 6, class: "c-axis", "text-anchor": i === 0 ? "start" : i === n - 1 ? "end" : "middle" }, esc(lbl));
  }
  // Holding window.
  if (win.holdFrom) {
    const a = x(win.holdFrom < win.from ? win.from : win.holdFrom), b = x(win.holdTo > win.to ? win.to : win.holdTo);
    g += svgEl("rect", { x: a.toFixed(1), y: m.t, width: Math.max(1, b - a).toFixed(1), height: ih, class: "c-band" });
    if (win.holdFrom >= win.from) {
      g += svgEl("line", { x1: a.toFixed(1), x2: a.toFixed(1), y1: m.t, y2: m.t + ih, class: "c-buy" });
      const right = a > m.l + iw * 0.7;
      g += svgEl("text", { x: (right ? a - 4 : a + 4).toFixed(1), y: m.t + 12, class: "c-note c-halo", "text-anchor": right ? "end" : "start" }, "First buy");
    }
  }
  // Price line.
  g += svgEl("path", { d: pts.map((p, i) => `${i ? "L" : "M"}${x(p.day).toFixed(1)},${y(p.close).toFixed(1)}`).join(""), class: "c-price" });
  // Average buy price.
  if (f.avgBuyPriceUsd) {
    const yy = y(f.avgBuyPriceUsd).toFixed(1);
    g += svgEl("line", { x1: m.l, x2: W - m.r, y1: yy, y2: yy, class: "c-avg" });
    g += svgEl("text", { x: W - m.r - 2, y: (+yy - 5).toFixed(1), class: "c-note c-halo", "text-anchor": "end" }, `Your average buy ${esc(priceText(f.avgBuyPriceUsd))}`);
  }
  // Warning signs: the only coloured marks.
  const close = new Map(pts.map((p) => [p.day, p.close]));
  const near = (d) => { for (let k = 0; k < 7; k++) { const v = close.get(addDays(d, -k)); if (v) return v; } return null; };
  // Numbers above the plot; when signs are close together, later numbers move right so none overlap.
  let lastLabel = -Infinity;
  for (const mk of win.shownMarks) {
    const xx = x(mk.day), v = near(mk.day);
    const lx = Math.max(xx, lastLabel + 14);
    lastLabel = lx;
    g += svgEl("line", { x1: xx.toFixed(1), x2: xx.toFixed(1), y1: m.t - 4, y2: m.t + ih, class: "c-mark-line" });
    if (v) g += svgEl("circle", { cx: xx.toFixed(1), cy: y(v).toFixed(1), r: 5, class: "c-mark" });
    g += svgEl("text", { x: lx.toFixed(1), y: m.t - 8, class: "c-mark-n", "text-anchor": "middle" }, String(mk.n));
  }
  // Sentinel's first warning while held: a dashed line and a diamond at that day's close, apart from the buy-day signs.
  const sm = f.sentinelMark;
  if (win.sentinelShown) {
    const xx = x(sm.day), v = near(sm.day);
    g += svgEl("line", { x1: xx.toFixed(1), x2: xx.toFixed(1), y1: m.t, y2: m.t + ih, class: "c-sentinel-line" });
    if (v) { const yy = y(v); g += svgEl("path", { d: `M${xx.toFixed(1)},${(yy - 7).toFixed(1)}l7,7l-7,7l-7,-7z`, class: "c-sentinel" }); }
    const right = xx > m.l + iw * 0.7;
    g += svgEl("text", { x: (right ? xx - 4 : xx + 4).toFixed(1), y: m.t + ih - 6, class: "c-sentinel-n c-halo", "text-anchor": right ? "end" : "start" }, "Sentinel warning");
  }
  g += svgEl("line", { x1: 0, x2: 0, y1: m.t, y2: m.t + ih, class: "c-cross", id: "cross", visibility: "hidden" });
  g += svgEl("circle", { cx: 0, cy: 0, r: 4, class: "c-dot", id: "cdot", visibility: "hidden" });
  g += svgEl("rect", { x: m.l, y: m.t, width: iw, height: ih, class: "c-hit", id: "chit" });
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("width", W); svg.setAttribute("height", H);
  svg.innerHTML = g;
  $("#scale-note").textContent = sc.log ? "The price scale is logarithmic: each gridline is 10 times the one below, so big moves fit." : "";

  // Hover / touch: crosshair and the day's close, plus any sign on that day.
  const hit = $("#chit"), tip = $("#ctip"), cross = $("#cross"), dot = $("#cdot");
  const move = (clientX) => {
    const box = svg.getBoundingClientRect();
    const px = ((clientX - box.left) / box.width) * W;
    const t = t0 + ((px - m.l) / iw) * (t1 - t0);
    let best = pts[0];
    for (const p of pts) if (Math.abs(Date.parse(p.day) - t) < Math.abs(Date.parse(best.day) - t)) best = p;
    const xx = x(best.day), yy = y(best.close);
    cross.setAttribute("x1", xx); cross.setAttribute("x2", xx); cross.setAttribute("visibility", "visible");
    dot.setAttribute("cx", xx); dot.setAttribute("cy", yy); dot.setAttribute("visibility", "visible");
    const marks = win.shownMarks.filter((mk) => mk.day === best.day);
    const held = win.holdFrom && best.day >= win.holdFrom && best.day <= win.holdTo;
    tip.innerHTML = `<b>${day(best.day)}</b><br>Closing price ${priceText(best.close)}${f.avgBuyPriceUsd ? `<br><span class="faint">${best.close >= f.avgBuyPriceUsd ? "Above" : "Below"} your average buy</span>` : ""}${held ? `<br><span class="faint">While you held it</span>` : ""}${marks.map((mk) => `<br><span class="loss">${mk.n}. ${esc(mk.label)}</span>`).join("")}${win.sentinelShown && sm.day === best.day ? `<br><span class="sentinel-text">${SENTINEL_NAME}: first warning (${esc(sm.rules.join("; "))})</span>` : ""}`;
    tip.hidden = false;
    const scale = box.width / W;
    tip.style.left = Math.max(0, Math.min(xx * scale + 12, box.width - 190)) + "px";
    tip.style.top = Math.max(0, yy * scale - 20) + "px";
  };
  const hide = () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); };
  hit.addEventListener("mousemove", (e) => move(e.clientX));
  hit.addEventListener("mouseleave", hide);
  hit.addEventListener("touchstart", (e) => move(e.touches[0].clientX), { passive: true });
  hit.addEventListener("touchmove", (e) => move(e.touches[0].clientX), { passive: true });
}
let resizeTimer = 0;
window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(drawChart, 150); });
document.addEventListener("click", (e) => {
  const b = e.target.closest("a[data-back]");
  if (!b || !lastAnalysis) return;
  e.preventDefault();
  history.back();
});

// ---------- router ----------
let prevView = "home";
function route() {
  const [path, query] = location.hash.replace(/^#/, "").split("?");
  const trade = path.match(/^\/trade\/([1-9A-HJ-NP-Za-km-z]{32,44})$/);
  const view = path === "/how" ? "how" : path === "/clear" ? "clear" : trade ? "trade" : "home";
  if (prevView === "home" && view !== "home") reportScroll = window.scrollY;
  document.querySelectorAll("[data-view]").forEach((s) => (s.hidden = s.dataset.view !== view));
  document.querySelectorAll(".av-nav a").forEach((a) => a.classList.toggle("active", a.dataset.route === view));
  let scrollTo = 0;
  if (view === "home") {
    const w = (new URLSearchParams(query ?? "").get("wallet") ?? "").trim();
    // Coming back from a trade: the report is still in memory, so show it again where it was.
    if (w && lastAnalysis && lastAnalysis.wallet === w) { if (!$("#out .av-card")) showReport(); scrollTo = prevView === "home" ? 0 : reportScroll; }
    else if (w) analyse(w);
  }
  if (view === "how") renderHow();
  if (view === "trade") renderTrade(trade[1]);
  prevView = view;
  window.scrollTo(0, scrollTo);
}
fetch("/api/health").then((r) => r.json()).then((h) => {
  DEMO = h.demoWallet && WALLET.test(h.demoWallet) ? h.demoWallet : null;
  if (DEMO) { $("#demo").setAttribute("href", `#/?wallet=${DEMO}`); $("#demo-wrap").hidden = false; }
}).catch(() => {});
initClear();
window.addEventListener("hashchange", route);
route();
