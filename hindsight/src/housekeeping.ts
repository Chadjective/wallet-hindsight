/** Small shared pieces of the server, kept apart so tests can import them. */
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { MAX_CACHE_AGE_MS } from "../../engine/src/cache.js";

export const WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/**
 * The one-click example wallet, from HINDSIGHT_DEMO_WALLET. It must be our own wallet or one
 * whose owner agreed to be shown; with none set, the site offers no example.
 */
export const DEMO_WALLET: string | null = WALLET.test(process.env.HINDSIGHT_DEMO_WALLET ?? "") ? process.env.HINDSIGHT_DEMO_WALLET! : null;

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

