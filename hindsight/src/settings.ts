/**
 * Settings and clients. Environment variables first, then a local .env file.
 *
 *   PORT                    web server port (default 3000)
 *   COINGECKO_PRO_API_KEY   CoinGecko Pro API key
 *   HINDSIGHT_DATA_DIR      optional folder for the 24-hour token-data cache (default ./.cache)
 *
 * Wallet requests (PnL, trades) never go to the disk cache: the cache files are
 * named after the request URL, and storing those would store which wallets
 * people looked up. Only token and SOL price data is cached on disk.
 */
import { join, resolve } from "node:path";
import { loadConfig } from "../../engine/src/config.js";
import { CoinGecko } from "../../engine/src/coingecko.js";
import { AvoidClient } from "../../engine/src/avoid.js";
import { DiskCache } from "../../engine/src/cache.js";
import { loadThresholds } from "./signals.js";

export function settings(cwd = process.cwd()) {
  const config = loadConfig({ cwd });
  const dataDir = process.env.HINDSIGHT_DATA_DIR ? resolve(process.env.HINDSIGHT_DATA_DIR) : resolve(cwd, ".cache");
  return {
    port: Number(process.env.PORT ?? 3000),
    apiKey: config.coingeckoApiKey || (process.env.CG_KEY_FROM_PROXY === "1" ? "injected-by-proxy" : ""),
    baseUrl: config.coingeckoBaseUrl,
    avoidApiBase: config.avoidApiBase,
    cacheDir: join(dataDir, "api"),
    thresholdsPath: resolve(cwd, "data/thresholds.json"),
  };
}

export function clients(cwd = process.cwd()) {
  const s = settings(cwd);
  if (!s.apiKey) {
    // One clear line instead of a stack trace when someone runs it without a key.
    console.error("COINGECKO_PRO_API_KEY is not set. Copy .env.example to .env, add your CoinGecko API key, and run this again.");
    process.exit(1);
  }
  const cache = new DiskCache(s.cacheDir);
  return {
    /** Token and SOL data, cached on disk for at most 24 hours. */
    cg: new CoinGecko({ apiKey: s.apiKey, baseUrl: s.baseUrl, cache }),
    /** Wallet data: never written to disk. */
    cgWallet: new CoinGecko({ apiKey: s.apiKey, baseUrl: s.baseUrl }),
    avoid: new AvoidClient({ baseUrl: s.avoidApiBase, cache }),
    thresholds: loadThresholds(s.thresholdsPath),
    cacheDir: s.cacheDir,
  };
}
