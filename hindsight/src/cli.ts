/** Run one analysis from the command line: npm run analyze -- <wallet> [--json] */
import { analyzeWallet } from "./analyze.js";
import { clients } from "./settings.js";

const wallet = process.argv[2];
if (!wallet) { console.error("Usage: npm run analyze -- <wallet> [--json]"); process.exit(1); }
const c = clients();
const a = await analyzeWallet(wallet, { ...c, onProgress: (s) => process.stderr.write(s.slice(0, 160) + "\n") });
if (process.argv.includes("--json")) console.log(JSON.stringify(a, null, 1));
else {
  console.log(a.summaryText);
  console.log("cost", a.cost, "losses", a.lossesTotal, "holdings", a.holdings.length);
  for (const p of a.patterns) console.log(" ", p.sentence);
  for (const l of a.losses) console.log("LOSS", l.symbol, Math.round(l.totalUsd), "first buy", l.firstBuy?.day ?? "-", l.signs.map((s) => `${s.key}:${s.status}`).join(" "), "| after", l.after?.d30?.vsSol?.toFixed(2), "| today", l.today.map((t) => t.key).join(","), "|", l.notes.join(" "));
  for (const p of a.positions) console.log("POS", p.symbol, "in", p.sol?.spentUsd?.toFixed(0), "yours", p.sol?.yoursUsd?.toFixed(0), "sol", p.sol?.solUsd?.toFixed(0), p.trades.stoppedBy, "|", p.timingText);
}
