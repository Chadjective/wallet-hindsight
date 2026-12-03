/**
 * Wallet Hindsight server: the website and one JSON endpoint that runs an
 * analysis in the background and reports its progress while it loads.
 *
 *   npm start
 *
 * Settings: PORT, COINGECKO_PRO_API_KEY, HINDSIGHT_DATA_DIR (optional; the
 * 24-hour token-data cache lives there).
 *
 * Privacy: the wallets people look up are never written to disk or to the log.
 * Finished analyses are kept in memory for one hour so a reload costs nothing,
 * then dropped.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { analyzeWallet, LIMITS, type Analysis } from "./analyze.js";
import { clients, settings } from "./settings.js";
import { HttpError } from "../../engine/src/http.js";
import type { Receipt, Sourced } from "../../engine/src/receipts.js";
import { sweepDiskCache, WALLET, DEMO_WALLET } from "./housekeeping.js";
import { BadInput, DEFAULT_RPC, RpcError, latestBlockhash, pricesFor, rpcClient, simulate, tokenAccounts } from "./dust.js";

const PUBLIC_DIR = fileURLToPath(new URL("../web/", import.meta.url));
const RESULT_TTL_MS = 60 * 60_000;
const ERROR_TTL_MS = 2 * 60_000;
const PER_IP_PER_HOUR = 10;
const MAX_RUNNING = 4;
const CHARTS_PER_IP_PER_HOUR = 120;
/** Clear-dead-tokens requests (accounts, blockhash, simulate) per visitor per hour. */
const DUST_PER_IP_PER_HOUR = 120;
const MAX_BODY = 32_768;
/** Pages of daily candles read per chart (about six months each). */
const CHART_PAGES = 6;
const MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const s = settings();
const c = clients();
// Solana RPC for "Clear dead tokens" (read, blockhash, simulate). The URL may hold a provider key: never logged.
const rpc = rpcClient(process.env.SOLANA_RPC_URL || DEFAULT_RPC);
const dustAllowed = limiter(DUST_PER_IP_PER_HOUR);

// ---- Analyses in memory only ----
type Job =
  | { status: "running"; progress: string; startedAt: number }
  | { status: "done"; analysis: Analysis; finishedAt: number }
  | { status: "error"; error: string; finishedAt: number };
const jobs = new Map<string, Job>();
const running = () => [...jobs.values()].filter((j) => j.status === "running").length;

function sweepJobs() {
  const now = Date.now();
  for (const [k, j] of jobs) {
    if (j.status === "done" && now - j.finishedAt > RESULT_TTL_MS) jobs.delete(k);
    if (j.status === "error" && now - j.finishedAt > ERROR_TTL_MS) jobs.delete(k);
  }
}

function start(wallet: string) {
  const job: Job = { status: "running", progress: "Starting…", startedAt: Date.now() };
  jobs.set(wallet, job);
  analyzeWallet(wallet, { ...c, avoidSiteUrl: "https://avoid.net", onProgress: (t) => (job.progress = t) })
    .then((analysis) => jobs.set(wallet, { status: "done", analysis, finishedAt: Date.now() }))
    .catch((err) => {
      // Log the kind of failure only: never the URL, which contains the wallet.
      console.error("analysis failed:", err instanceof HttpError ? `HTTP ${err.status}` : err instanceof Error ? err.name : "unknown");
      const msg = err instanceof HttpError && err.status === 429 ? "CoinGecko is busy right now. Try again in a minute." : "A data source did not answer. Try again shortly.";
      jobs.set(wallet, { status: "error", error: msg, finishedAt: Date.now() });
    });
}

// ---- Rate limit per visitor (IP addresses only, in memory, for one hour) ----
function limiter(perHour: number) {
  const hits = new Map<string, number[]>();
  setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some((t) => now - t < 3600_000)) hits.delete(k); }, 10 * 60_000).unref();
  return (ip: string): boolean => {
    const now = Date.now();
    const recent = (hits.get(ip) ?? []).filter((t) => now - t < 3600_000);
    if (recent.length >= perHour) { hits.set(ip, recent); return false; }
    recent.push(now); hits.set(ip, recent); return true;
  };
}
const allowed = limiter(PER_IP_PER_HOUR);
const chartAllowed = limiter(CHARTS_PER_IP_PER_HOUR);

async function readJson(req: IncomingMessage): Promise<any> {
  let size = 0;
  const parts: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new BadInput("request too large");
    parts.push(chunk as Buffer);
  }
  try { return JSON.parse(Buffer.concat(parts).toString("utf8") || "{}"); } catch { throw new BadInput("not JSON"); }
}

/** POST /api/dust/*: the wallet travels in the body, never in a URL, and is not logged. */
async function handleDust(p: string, req: IncomingMessage, res: ServerResponse) {
  if (!dustAllowed(clientIp(req))) return send(res, 429, { error: "Too many requests this hour. Try again later." });
  try {
    const body = await readJson(req);
    const owner = typeof body.owner === "string" ? body.owner.trim() : "";
    if (p === "/api/dust/blockhash") return send(res, 200, await latestBlockhash(rpc));
    if (!WALLET.test(owner)) return send(res, 400, { error: "That does not look like a Solana wallet address." });
    if (p === "/api/dust/accounts") {
      const accounts = await tokenAccounts(rpc, owner);
      const held = accounts.filter((a) => a.amount !== "0" && !a.isNative).map((a) => a.mint);
      const { prices, receipts, notPriced } = await pricesFor(c.cgWallet, held);
      return send(res, 200, { accounts, prices, receipts, notPriced, readAt: new Date().toISOString() });
    }
    if (p === "/api/dust/simulate") {
      if (typeof body.tx !== "string" || body.tx.length > 2000 || !Array.isArray(body.accounts) || body.accounts.length > 64) return send(res, 400, { error: "Bad simulation request." });
      return send(res, 200, await simulate(rpc, owner, body.tx, body.accounts));
    }
    return send(res, 404, { error: "Not found" });
  } catch (err) {
    if (err instanceof BadInput) return send(res, 400, { error: `Refused: ${err.message}` });
    console.error("dust request failed:", err instanceof HttpError ? `HTTP ${err.status}` : err instanceof Error ? err.name : "unknown");
    return send(res, 502, { error: err instanceof RpcError ? "The Solana network node did not answer. Try again shortly." : "A data source did not answer. Try again shortly." });
  }
}
const clientIp = (req: IncomingMessage) => String(req.headers["x-forwarded-for"] ?? req.socket.remoteAddress ?? "?").split(",")[0]!.trim();

// ---- HTTP ----
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".ico": "image/x-icon" };

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": "application/json", "x-content-type-options": "nosniff", "cache-control": "no-store", ...headers });
  res.end(JSON.stringify(body));
}

function serveStatic(path: string, res: ServerResponse) {
  const clean = normalize(path).replace(/^(\.\.[/\\])+/, "");
  let file = join(PUBLIC_DIR, clean === "/" ? "index.html" : clean);
  if (!file.startsWith(PUBLIC_DIR) || !existsSync(file) || statSync(file).isDirectory()) file = join(PUBLIC_DIR, "index.html");
  res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "x-content-type-options": "nosniff", "cache-control": extname(file) === ".html" ? "no-cache" : "public, max-age=3600" });
  res.end(readFileSync(file));
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://local");
  const p = url.pathname;
  if (req.method === "POST" && p.startsWith("/api/dust/")) return handleDust(p, req, res);
  if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, { error: "GET only" });

  if (p === "/api/health") {
    return send(res, 200, { ok: true, running: running(), kept: jobs.size, thresholdsAsOf: c.thresholds?.asOf ?? null, demoWallet: DEMO_WALLET, limits: { ...LIMITS, analysesPerIpPerHour: PER_IP_PER_HOUR, resultMinutes: RESULT_TTL_MS / 60_000 } }, { "cache-control": "public, max-age=30" });
  }

  if (p === "/api/analysis") {
    const wallet = (url.searchParams.get("wallet") ?? "").trim();
    if (!WALLET.test(wallet)) return send(res, 400, { error: "That does not look like a Solana wallet address." });
    sweepJobs();
    const job = jobs.get(wallet);
    if (job?.status === "done") return send(res, 200, { status: "done", analysis: job.analysis }, { "cache-control": "private, max-age=300" });
    if (job?.status === "running") return send(res, 202, { status: "running", progress: job.progress, startedAt: new Date(job.startedAt).toISOString() });
    if (job?.status === "error") { jobs.delete(wallet); return send(res, 502, { status: "error", error: job.error }); }
    if (running() >= MAX_RUNNING) return send(res, 503, { error: "Several analyses are running right now. Try again in a minute." }, { "retry-after": "30" });
    if (!allowed(clientIp(req))) return send(res, 429, { error: `You have run ${PER_IP_PER_HOUR} analyses this hour. Try again later.` });
    start(wallet);
    return send(res, 202, { status: "running", progress: "Starting…", startedAt: new Date().toISOString() });
  }

  if (p === "/api/chart") {
    // A token's daily prices for the trade detail screen. Token data only: no wallet is sent here.
    const mint = (url.searchParams.get("mint") ?? "").trim();
    if (!MINT.test(mint)) return send(res, 400, { error: "That does not look like a Solana token address." });
    // Optional `from` and `to` (YYYY-MM-DD): the days wanted. CoinGecko returns about six months of daily
    // candles per request, so older pages are read (ending at `to`) until `from` is covered, at most CHART_PAGES.
    // Optional `pool`: the pool of the first buy. The token's own daily prices follow its biggest pool today,
    // which may be newer than the purchase; when they start after `from`, the first-buy pool is read instead.
    const from = url.searchParams.get("from") ?? "";
    const pool = (url.searchParams.get("pool") ?? "").trim();
    if (from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) return send(res, 400, { error: "from must be a date (YYYY-MM-DD)." });
    if (pool && !MINT.test(pool)) return send(res, 400, { error: "That does not look like a Solana pool address." });
    if (!chartAllowed(clientIp(req))) return send(res, 429, { error: "Too many charts this hour. Try again later." });
    const to = url.searchParams.get("to") ?? "";
    if (to && !/^\d{4}-\d{2}-\d{2}$/.test(to)) return send(res, 400, { error: "to must be a date (YYYY-MM-DD)." });
    const fromSec = from ? Date.parse(`${from}T00:00:00Z`) / 1000 : Infinity;
    const toSec = to ? Date.parse(`${to}T00:00:00Z`) / 1000 + 86_400 : NaN;
    const firstBefore = Number.isFinite(toSec) && toSec < Date.now() / 1000 ? toSec : undefined;
    const readPages = async (get: (before?: number) => Promise<Sourced<any>>) => {
      const list: number[][] = [];
      const receipts: Receipt[] = [];
      let before: number | undefined = firstBefore;
      for (let page = 0; page < CHART_PAGES; page++) {
        const r = await get(before);
        const rows: number[][] = (r.data as any)?.data?.attributes?.ohlcv_list ?? [];
        receipts.push(r.receipt);
        list.push(...rows);
        const oldest = Math.min(...rows.map((x) => Number(x[0])));
        if (!rows.length || !Number.isFinite(oldest) || oldest <= fromSec || oldest === before) break;
        before = oldest;
      }
      return { list, receipts, oldest: Math.min(...list.map((x) => Number(x[0]))) };
    };
    try {
      let tokenSeries: Awaited<ReturnType<typeof readPages>> | null = null;
      try { tokenSeries = await readPages((before) => c.cg.tokenOhlcv(mint, "day", { limit: 1000, beforeTimestamp: before })); }
      catch (err) { if (!(err instanceof HttpError && (err.status === 400 || err.status === 404))) throw err; }
      let best = tokenSeries, source: "token" | "pool" = "token";
      if (pool && (!tokenSeries || !tokenSeries.list.length || tokenSeries.oldest > fromSec)) {
        try {
          const poolSeries = await readPages((before) => c.cg.poolOhlcv(pool, "day", { token: mint, limit: 1000, beforeTimestamp: before }));
          if (poolSeries.list.length && (!best || !best.list.length || poolSeries.oldest < best.oldest)) { best = poolSeries; source = "pool"; }
        } catch (err) { if (!(err instanceof HttpError && (err.status === 400 || err.status === 404))) throw err; }
      }
      if (!best || !best.list.length) return send(res, 404, { error: "CoinGecko has no daily prices for this token." });
      return send(res, 200, { mint, source, ohlcv: best.list, receipts: best.receipts }, { "cache-control": "public, max-age=3600" });
    } catch (err) {
      if (err instanceof HttpError && (err.status === 400 || err.status === 404)) return send(res, 404, { error: "CoinGecko has no daily prices for this token." });
      console.error("chart failed:", err instanceof HttpError ? `HTTP ${err.status}` : err instanceof Error ? err.name : "unknown");
      return send(res, 502, { error: "CoinGecko did not answer. Try again shortly." });
    }
  }

  if (p.startsWith("/api/")) return send(res, 404, { error: "Not found" });
  return serveStatic(p, res);
}

createServer((req, res) => {
  handle(req, res).catch((err) => {
    console.error("request failed:", err instanceof Error ? err.name : "unknown");
    if (!res.headersSent) send(res, 500, { error: "Something went wrong. Try again shortly." });
  });
}).listen(s.port, () => console.log(`Wallet Hindsight listening on ${s.port}; API key ${s.apiKey ? "set" : "MISSING"}`));

setInterval(sweepJobs, 5 * 60_000).unref();
const sweep = () => { try { sweepDiskCache(c.cacheDir); } catch { /* best effort */ } };
sweep();
setInterval(sweep, 60 * 60_000).unref();
