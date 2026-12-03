/** Small shared pieces of the server, kept apart so tests can import them. */
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { MAX_CACHE_AGE_MS } from "../../engine/src/cache.js";

export const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** The one-click example: a successful, ordinary-looking trader (top trader on MEW and MOODENG). */
export const DEMO_WALLET = "7GBD3t2xWGbu9xhQP9r81EEbwhFvSp3Si4ki4gi7Sss6";

/** The disk cache holds token and SOL prices only; delete anything older than 24 hours. */
export function sweepDiskCache(dir: string, maxAgeMs = MAX_CACHE_AGE_MS, now = Date.now()): number {
  if (!existsSync(dir)) return 0;
  let removed = 0;
  for (const sub of readdirSync(dir)) {
    const p = join(dir, sub);
    if (!statSync(p).isDirectory()) continue;
    for (const f of readdirSync(p)) {
      const file = join(p, f);
      if (now - statSync(file).mtimeMs > maxAgeMs) { rmSync(file, { force: true }); removed++; }
    }
  }
  return removed;
}

