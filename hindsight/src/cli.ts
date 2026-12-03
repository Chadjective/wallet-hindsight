/** Run one analysis from the command line: npm run analyze -- <wallet> [--json] */
import { analyzeWallet } from "./analyze.js";
import { clients } from "./settings.js";

const wallet = process.argv[2];
if (!wallet) { console.error("Usage: npm run analyze -- <wallet> [--json]"); process.exit(1); }
const c = clients();
const t0 = Date.now();
const a = await analyzeWallet(wallet, { ...c, onProgress: (s) => process.stderr.write(s + "\n") });
if (process.argv.includes("--json")) console.log(JSON.stringify(a, null, 1));
else {
  console.log(a.summaryText);
  console.log("cost", a.cost, "seconds", Math.round((Date.now() - t0) / 1000));
  for (const p of a.positions) console.log(p.symbol, "in", p.sol?.spentUsd?.toFixed(0), "yours", p.sol?.yoursUsd?.toFixed(0), "sol", p.sol?.solUsd?.toFixed(0), "trades", p.trades.found, p.trades.expected, p.trades.windowsRead, p.trades.stoppedBy, "|", p.timingText, "| avoid", p.avoid?.slug, p.avoid?.trustScore, "| fired", p.signals?.results.filter((s) => s.fired).map((s) => s.key).join(","), p.notes.join(" "));
}
