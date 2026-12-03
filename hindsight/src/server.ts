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
import { sweepDiskCache, WALLET, DEMO_WALLET } from "./housekeeping.js";

const PUBLIC_DIR = fileURLToPath(new URL("../web/", import.meta.url));
const RESULT_TTL_MS = 60 * 60_000;
const ERROR_TTL_MS = 2 * 60_000;
const PER_IP_PER_HOUR = 10;
const MAX_RUNNING = 4;

const s = settings();
const c = clients();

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
const hits = new Map<string, number[]>();
function allowed(ip: string): boolean {
  const now = Date.now();
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 3600_000);
  if (recent.length >= PER_IP_PER_HOUR) { hits.set(ip, recent); return false; }
  recent.push(now); hits.set(ip, recent); return true;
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
