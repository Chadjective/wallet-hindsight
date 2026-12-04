// Wallet Hindsight: "What Sentinel would have told you". Renders the replay the server
// computed (hindsight/src/replay.ts); nothing is recalculated here. Formatting helpers are
// passed in from app.js so the figures look the same everywhere.

export const SENTINEL_NAME = "Sentinel";
const SENTINEL_HOME = "https://avoid-sentinel-production.up.railway.app/";

const pct = (x) => (x === null || x === undefined ? "—" : `${x >= 0 ? "+" : ""}${(x * 100).toFixed(Math.abs(x) < 0.1 ? 1 : 0)}%`);

/** "Price move against SOL over 14 days −52% (fires at −16.6% or lower)". */
export function ruleText(v) {
  if (v.value === null || v.value === undefined) return `${v.label}: — (not enough data that day)`;
  const at = v.threshold === null ? "no threshold" : `fires at ${pct(v.threshold)} or ${v.direction === "above" ? "higher" : "lower"}`;
  return `${v.label} ${pct(v.value)} (${at})${v.note && !v.fired ? `; ${v.note.toLowerCase()}` : ""}`;
}

const END = { today: "today (still held)", last_sell: "the last sell", last_trade_found: "the last trade found" };
const OUTCOME = { fell_further: "fell further", rose: "went on to rise", flat: "ended where it was", no_later_price: "no later price" };

function statusLine(r, h) {
  if (r.status === "fired") return `Warned on ${h.day(r.fire.day)}: ${h.esc(r.fire.fired.map(ruleText).join("; "))}`;
  if (r.status === "no_warning") return `No warning while you held it.`;
  return `Couldn't check.`;
}

function afterLine(r, h, priceText) {
  if (r.status !== "fired") return h.esc(r.detail);
  const parts = [];
  if (r.after) parts.push(`After the warning the price ${OUTCOME[r.outcome]}: ${pct(r.after.move)} from the ${h.day(r.fire.close.day)} close to ${h.day(r.after.endDay)} (${END[r.window.end]}).`);
  else parts.push(`No later daily price in the holding window.`);
  parts.push(r.whatIf ? `What-if: ${h.signed(r.whatIf.resultUsd)} against ${h.signed(r.whatIf.actualUsd)} actually.` : h.esc(r.whatIfNote));
  return parts.join(" ");
}

/** The report section: a compact summary block, each position behind a "details" toggle. */
export function sentinelBlock(a, ref, h) {
  const rp = a.replay;
  if (!rp || !rp.rows?.length) return "";
  const s = rp.summary;
  const rows = rp.rows.filter(Boolean);
  const allIds = rows.flatMap((r) => [...r.priceReceipts, ...r.holderReceipts]);
  let html = `<div class="av-card sentinel-card"><p class="av-label">What <a href="${SENTINEL_HOME}" target="_blank" rel="noopener">Sentinel</a> would have told you · a what-if</p>
    <p class="summary-line sentinel-line">${h.esc(s.sentence)}${ref(allIds)}</p>
    <div class="av-stats sentinel-stats">
      <div class="av-stat"><div class="num">${s.fired} <small class="faint">of ${s.positions}</small></div><div class="cap">Warned while held</div></div>
      <div class="av-stat"><div class="num">${s.fellFurther}</div><div class="cap">Then fell further</div></div>
      <div class="av-stat"><div class="num">${s.rose}</div><div class="cap">Then went on to rise</div></div>
      <div class="av-stat"><div class="num">${s.noWarning} · ${s.cantCheck}</div><div class="cap">No warning · couldn't check</div></div>
    </div>`;
  if (s.moneySentence) html += `<p class="prose sentinel-money">${h.esc(s.moneySentence)}</p>`;
  html += `<p class="faint prose">Sentinel's three measured rules (price against SOL over 14 days, price against its highest so far, holder count over 14 days) were replayed on each day from the first buy to the last sell, or to today if still held, using only data up to that day. The what-if is simplified: everything held is sold at that day's daily close, ignoring fees, slippage and any sells after that day; the amount held comes from the wallet's trades, only when all of them were found. "Fell further" and "went on to rise" compare that close with the price at the end of the holding window. <a href="#/how">Method</a>.</p>`;
  html += `<details class="more"><summary>Each position: ${rows.filter((r) => r.side === "loss").length} biggest losses, ${rows.filter((r) => r.side === "win").length} biggest wins</summary><div class="av-rows">`;
  for (const r of rows) {
    const fig = r.whatIf ? `<span class="row-fig" title="What-if result minus the actual result">${h.signed(r.whatIf.differenceUsd)} <small class="faint">vs actual</small>${ref(r.tradeReceipts)}</span>` : `<span class="row-fig faint">—</span>`;
    html += `<div class="av-row tight ${r.status === "fired" ? "warning" : ""}"><span class="row-main"><span class="row-sym">${h.tradeLink(r.mint, h.tok(r))}</span> <span class="av-tag ${r.side === "loss" ? "critical" : "ok"}">${r.side === "loss" ? "loss" : "win"} ${h.signed(r.actualUsd)}</span>${ref(r.pnlReceipt)}
      <span class="row-sub">${statusLine(r, h)}${ref(r.status === "fired" ? receiptsFor(r) : [...r.priceReceipts, ...r.holderReceipts])}</span>
      <span class="row-sub">${afterLine(r, h)}${r.notes.length ? ` <span class="faint">${h.esc(r.notes.join(" "))}</span>` : ""}</span></span>${fig}</div>`;
  }
  html += `</div></details></div>`;
  return html;
}

/** Receipts for the rules that fired: prices and SOL for the price rules, the holder chart for the holder rule. */
function receiptsFor(r) {
  const keys = new Set(r.fire.fired.map((v) => v.key));
  return [...(keys.has("price_vs_sol_14d") || keys.has("from_peak_so_far") ? r.priceReceipts : []), ...(keys.has("holders_14d") ? r.holderReceipts : [])];
}

/** The card on the trade detail screen. */
export function sentinelTradeCard(f, a, ref, h) {
  const r = f.sentinel;
  let html = `<div class="av-card"><p class="av-label">What Sentinel would have told you · a what-if</p>`;
  if (!a.replay) return html + `<p class="muted">This report was made before this section existed. Run it again to see it.</p></div>`;
  if (!r) return html + `<p class="muted">Sentinel's rules are replayed for the ${a.limits.losses} biggest losses and ${a.limits.wins ?? 10} biggest wins; this token is not one of them.</p></div>`;
  const fact = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
  html += `<dl class="facts">`;
  html += fact("Days replayed", r.window ? `${h.day(r.window.from)} (first buy) to ${h.day(r.window.to)} (${END[r.window.end]})${ref(r.tradeReceipts)}` : "—");
  if (r.status === "fired") {
    html += fact("First warning", `<span class="av-tag warning">${h.day(r.fire.day)}</span>${h.shown ? ` <span class="faint">(the diamond on the chart)</span>` : ""}${ref(receiptsFor(r))}`);
    html += fact("Sentinel's rules that day", `<ul class="mono-list">${r.fire.values.map((v) => `<li>${v.fired ? "<b>fired</b> · " : ""}${h.esc(ruleText(v))}</li>`).join("")}</ul>`);
    html += fact("That day's close", r.fire.close ? `${h.priceText(r.fire.close.usd)}${r.fire.close.day !== r.fire.day ? ` (from ${h.day(r.fire.close.day)}, the last daily price before)` : ""}${ref(r.priceReceipts)}` : "—");
    html += fact("After the warning", r.after ? `The price ${OUTCOME[r.outcome]}: ${pct(r.after.move)} to ${h.day(r.after.endDay)}${ref(r.priceReceipts)}` : "No later daily price in the holding window.");
    if (r.whatIf) {
      const w = r.whatIf;
      html += fact("What-if: sold everything held that day", `${h.esc(r.whatIfNote)}${ref([...r.tradeReceipts, ...r.priceReceipts])}`);
      html += fact("What-if against actual", `<b>${h.signed(w.differenceUsd)}</b> <span class="faint">(${h.signed(w.resultUsd)} what-if, ${h.signed(w.actualUsd)} actual by CoinGecko)</span>${ref(r.pnlReceipt)}`);
    } else html += fact("What-if", h.esc(r.whatIfNote));
  } else html += fact(r.status === "no_warning" ? "No warning while you held it" : "Couldn't check", h.esc(r.detail) + ref([...r.priceReceipts, ...r.holderReceipts]));
  html += `</dl>`;
  if (r.notes.length) html += `<p class="faint">${h.esc(r.notes.join(" "))}</p>`;
  html += `<p class="faint prose">Simplified what-if: everything held at the end of the warning day sold at that day's daily close; fees, slippage and any sells after that day are ignored. The rules used only data up to each day. The chart's prices come from on-chain daily candles and can differ slightly from the daily prices the rules used.</p></div>`;
  return html;
}
