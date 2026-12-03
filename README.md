# Wallet Hindsight

**What did your meme coins really do for you?**

Paste a Solana wallet. Wallet Hindsight reads its trading history from CoinGecko's on-chain API and says, in plain words:

1. **The headline**: total profit and loss on meme tokens (taken from sales, and on paper), how many tokens were traded and how many ended in profit.
2. **Against simply holding SOL**: for the wallet's biggest positions, what the trades came to, next to what the same money put into SOL on the same days would be worth.
3. **Timing**: the average sell price against the highest daily price after the first buy ("sold at 40% of the later peak", "held some through a fall of 98% from that peak").
4. **Warning signs and records**: AVOID.NET's sourced page and trust score for each token, and AVOID Sentinel's measured warning signs as they stood the day before the wallet's first buy.
5. **A shareable summary** to copy, and a link per token to its [Sentinel](https://avoid-sentinel-production.up.railway.app/) brief.

Every figure carries a numbered receipt: the request, when it was made, and the SHA-256 of the exact response.

Part of the AVOID.NET family of entries for CoinGecko's Long Tail hackathon (Consumer track), with [Sentinel](https://avoid-sentinel-production.up.railway.app/), [Repeat Winners](https://repeat-winners-production.up.railway.app/) and [Long Tail Ledger](https://long-tail-ledger-production.up.railway.app/).

## Why it matters (Consumer track)

Most people who trade meme tokens only remember the wins. Wallet trackers show a profit number but not the question that matters: *was this better than just holding SOL?* Hindsight answers it like for like, on the same days, from the wallet's own trades, with nothing to install and nothing to sign: a wallet address is public, and the page only reads.

## The example wallet

The one-click example is `7GBD3t2xWGbu9xhQP9r81EEbwhFvSp3Si4ki4gi7Sss6`, a top trader on MEW and MOODENG on CoinGecko's top-traders lists and an ordinary-looking, successful trader. What Hindsight showed for it on 3 December 2026 (from the run behind the screenshots; figures change as prices move):

- 112 meme tokens traded, 52 ended in profit; profit and loss on them **+$2.69M** (+$2.92M taken, -$222K on paper). SOL, staked SOL and stablecoins are left out and listed.
- 8 of its 10 biggest positions could be compared in full: **$3.58M put in; the trades came to $4.22M; the same money in SOL on the same days would be $3.52M.** 5 of the 8 beat SOL.
- MEW: sold on average at 50% of the later daily peak; $1.69M from trades against $1.14M in SOL. SLERF: $920K against $1.13M in SOL.
- AVOID.NET has pages for MEW (trust score 75), LIBRA (0) and ACT (13).
- That analysis made 95 new CoinGecko requests and reused 21 cached token-price responses.

Other wallets tried: a large trader from WIF's top-traders list (105 tokens; several positions lost most of the money put in, e.g. one where $1.16M put in came to about $5K), a very busy wallet with 27,283 tokens (only the first 1,500 are read; its biggest positions have no daily prices on CoinGecko and are reported as not compared), and an address with no trades (one request, "nothing to look back on").

## How it uses CoinGecko's on-chain API

| Endpoint | Used for |
|---|---|
| `GET /onchain/wallets/{wallet}/pnl?networks=solana` | Profit and loss per token, buy and sell counts, average prices (paginated, 300 per page) |
| `GET /onchain/networks/solana/wallets/{wallet}/trades?token=&from=&to=` | Each buy and sell of a token (time, USD), 30 days per request |
| `GET /onchain/networks/solana/tokens/{token}/info` | Whether the token is listed on CoinGecko (`coingecko_coin_id`) |
| `GET /coins/{id}/market_chart?days=max&interval=daily` | Daily prices of listed tokens, and of SOL |
| `GET /onchain/networks/solana/tokens/{token}/ohlcv/day` | Daily closing prices of tokens that are not listed |

AVOID.NET: `GET /api/v1/lookup?address=` and `GET /api/v1/investigations/{slug}` (public, no key).

**Cost of one analysis.** 1 request per PnL page (up to 5), 1 for SOL's prices, and per position (10): 1 token-info request, 1 price-history request, and 1 trades request per 30-day window read. Reading stops as soon as every buy and sell the PnL endpoint counts has been found, so a token traded soon after launch costs 1 to 3 trade requests. Caps: 18 windows per token, 3 pages of 300 trades per window, 120 trade requests per analysis. Each result shows the requests it made. Token and SOL prices are cached on disk for a few hours (never more than 24); finished analyses stay in memory for an hour; each visitor can run 10 analyses an hour.

## Method

- **Meme tokens** are all tokens in the PnL except SOL, staked SOL and stablecoins (matched by address or symbol), which are what a wallet trades *with*. "Ended in profit" means realized plus unrealized above zero.
- **Positions studied**: the 10 tokens with the most USD put in (`total_buy_usd`), because that is where the money went. Airdrops (no buys) are never picked.
- **Your trades** = USD received from sales + tokens bought and not sold, valued at today's daily price (whether still in the wallet or moved).
- **Same money in SOL**: each buy's USD buys SOL at CoinGecko's daily SOL price for that date. When the wallet sells a share of the tokens it holds (say 40%), the SOL side sells the same share of its SOL on the same date at that day's price. What is left is valued at today's SOL price. Both sides are exposed for the same days.
- **Transferred-in tokens**: when a wallet sells more than its own buys, only the part of each sale covered by its buys is counted, on both sides.
- **Left out**: trades CoinGecko marks as anomalous. Positions where not every trade was found are shown with a `*` and kept out of the totals.
- **Reading trades**: CoinGecko returns a wallet's trades for at most 30 days per request, so Hindsight reads forward month by month from three days before the token's first daily price. For tokens whose history starts long before the wallet traded them, a second pass starts again two months before the wallet's earliest trade found on another position.
- **Timing**: daily prices from the market chart when the token is listed, otherwise on-chain daily candles. The later peak is the highest daily price from the first buy to today; the average sell price is CoinGecko's. Daily prices miss moves within a day, so a sale can land above the "peak".
- **Warning signs**: Sentinel's `price_vs_sol_14d`, `from_peak_so_far` and `volume_trend_7d`, computed on prices up to the day before the first buy, with thresholds and hit/false-alarm rates from Long Tail Ledger's study (`data/thresholds.json`). The holder-count sign is not shown: holder history before a past date is not available.

## Limits

- Solana only, and only trades CoinGecko indexes. Some tokens have no daily prices, and some wallets' trades of a token are not returned; those positions are reported as not compared, with the reason.
- Fees and network costs are not counted on either side.
- Very busy wallets: only the first 1,500 tokens are read for the counts; wallet-wide totals still come from CoinGecko.
- It describes what happened. It is not a prediction and not financial advice.

## Privacy

Wallets people look up are never written to disk or to logs. Wallet requests do not use the disk cache (cache files are named after the request URL). A finished analysis is kept in memory for one hour, then dropped. Rate limiting keeps IP addresses in memory for an hour.

## Run it

```bash
npm ci
cp .env.example .env      # add COINGECKO_PRO_API_KEY
npm start                 # http://localhost:3000
npm run analyze -- 7GBD3t2xWGbu9xhQP9r81EEbwhFvSp3Si4ki4gi7Sss6   # one analysis in the terminal
npm test && npm run typecheck
```

Settings: `PORT`, `COINGECKO_PRO_API_KEY`, `HINDSIGHT_DATA_DIR` (optional; the token-price cache goes in `<dir>/api`).

HTTP API: `GET /api/analysis?wallet=<address>` starts an analysis or reports its progress (`202 {status:"running", progress}`), then returns `200 {status:"done", analysis}`. `GET /api/health` gives the limits.

Code: `hindsight/src/calc.ts` (the calculations, tested in `hindsight/test/`), `analyze.ts` (one analysis), `server.ts`, `hindsight/web/` (the page). `engine/` is the shared data engine copied from AVOID Sentinel (see `engine/VERSION`); `hindsight/src/signals.ts` and `data/thresholds.json` are copied from Sentinel unchanged.

## Attribution

Data provided by [CoinGecko](https://www.coingecko.com/en/api). Records from [AVOID.NET](https://avoid.net). Raw API responses are never committed and nothing stored is older than 24 hours.

## Licence

MIT. See `LICENSE`.
