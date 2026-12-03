# Wallet Hindsight

**What did your meme coins really do for you?**

Paste a Solana wallet, or connect Phantom read-only. Wallet Hindsight reads the wallet's history from CoinGecko's on-chain API and shows, in plain words:

1. **Profit and loss per token, losses first.** CoinGecko's own figures, shown as given and never recalculated. Winners are folded below.
2. **What was visible on the day you bought.** For the 10 biggest losses: the warning signs that could be seen *on the day of the first purchase*, each one dated using only data from before that day. Signs with no dated data are marked "can't check" and are never counted.
3. **Repeated signs**, for example "Holder counts were already falling before 3 of your 5 biggest losses". Only dated signs are counted.
4. **Your current tokens**, each with a link to its [AVOID Sentinel](https://avoid-sentinel-production.up.railway.app/) brief, and one button to watch them all in Sentinel.
5. **Against simply holding SOL** (secondary): what the biggest trades came to, next to the same money put into SOL on the same days.
6. **A share card**: a downloadable PNG with the summary line and totals rounded to a range. It never shows the address or exact amounts.

Every figure carries a numbered receipt: the request, when it was made, and the SHA-256 of the exact response.

It is part of the AVOID.NET family of entries for CoinGecko's Long Tail hackathon (Consumer track), alongside [Sentinel](https://avoid-sentinel-production.up.railway.app/), [Repeat Winners](https://repeat-winners-production.up.railway.app/) and [Long Tail Ledger](https://long-tail-ledger-production.up.railway.app/). It uses the shared AVOID.NET look (`hindsight/web/avoid-theme.css` and `avoid-theme.js`, copied unchanged), with light and dark themes.

## Why it matters (Consumer track)

Most people who trade meme tokens remember the wins. Hindsight starts with the losses and asks a fair question: *what could have been seen on the day you bought?* It does not ask what is known now. Every sign is dated, so a later crash never gets presented as something that was visible earlier. The wording describes; it does not blame: "This sign was visible on the day you bought." There is nothing to install and nothing to sign, because a wallet address is public and the page only reads it.

## The example wallet

The one-click example is `7GBD3t2xWGbu9xhQP9r81EEbwhFvSp3Si4ki4gi7Sss6`, a top trader on MEW and MOODENG on CoinGecko's top-traders lists. These are the results for it on 3 December 2026 (from the run behind the screenshots; figures change as prices move):

- **Tokens:** 112 meme tokens traded; 52 ended in profit and 60 in a loss.
- **Profit and loss:** +$2.69M (+$2.92M realized, −$222K unrealized). SOL, staked SOL and stablecoins are left out and listed.
- **Biggest losses:** SLERF −$93K, CATS −$81K, Hobbes −$72K, WIT −$45K, Quant −$40K.
- **Dated signs:**
  - Of the 10 biggest losses examined, 6 have a known purchase day. No dated sign was visible for any of them.
  - Most signs are "can't check" for these early-2024 purchases. CoinGecko's holder history for these tokens starts around October 2024, liquidity events start on 24 June 2026, and several tokens had too few daily prices before the purchase.
  - Hindsight shows this rather than guessing.
- **Against SOL:** 8 of the 10 biggest positions could be compared in full. $3.58M went in; the trades came to $4.22M, and the same money in SOL would be $3.52M. 5 of the 8 beat SOL. MEW was sold on average at 50% of its later daily peak.
- **AVOID.NET pages:** MEW (trust score 75), LIBRA (0) and ACT (13).
- **Cost:** about 12–17 seconds, with 106 new CoinGecko requests and 35 served from cache (104 of them wallet-trades requests).

Other wallets tried:
- **A large trader from WIF's top-traders list:** 105 tokens. Several positions lost most of the money put in.
- **A very busy wallet with 27,283 tokens:** only the first 1,500 are read and 300 listed; its biggest positions have no daily prices and are reported as not compared.
- **An address with no trades:** one request, "nothing to look back on".

## How it uses CoinGecko's API

| Endpoint | Used for |
|---|---|
| `GET /onchain/wallets/{wallet}/pnl?networks=solana` | Profit and loss per token, buy and sell counts (paginated, 300 per page) |
| `GET /onchain/wallets/{wallet}/balances` | Tokens currently held (for the watch button and brief links) |
| `GET /onchain/networks/solana/wallets/{wallet}/trades?token=&from=&to=` | The day of the first purchase, its pool, and each buy and sell (30 days per request) |
| `GET /onchain/networks/solana/tokens/{token}/info` | Listing (`coingecko_coin_id`), plus today's top-10 share, mint and freeze authority |
| `GET /onchain/networks/solana/tokens/{token}/holders_chart` | Holder counts before the purchase |
| `GET /onchain/networks/solana/pools/{pool}/liquidity_events` | Liquidity added and removed in the month before the purchase |
| `GET /coins/{id}/market_chart?days=max&interval=daily` | Daily prices of listed tokens, and of SOL |
| `GET /onchain/networks/solana/tokens/{token}/ohlcv/day` | Daily closes of tokens that are not listed |

From AVOID.NET: `GET /api/v1/lookup?address=` and `GET /api/v1/investigations/{slug}` (public, no key). These give each token's page, its creation date and its exactly dated events.

**Cost of one analysis:**
- **Profit and loss:** 1 request per PnL page (up to 5).
- **Holdings and SOL:** 1 for balances and 1 for SOL's prices.
- **Per token examined:** for each loss and position (up to 10 of each, overlapping), 1 token-info request, 1 price-history request, 1 holders-chart request, up to 4 liquidity-event pages (only for purchases from 24 June 2026), and 1 trades request per 30-day window read.
- **Caps:** trade reading stops at the first buy for a loss, or once every buy and sell is found for a position. 18 windows per token, 3 pages of trades per window, 150 trade requests per analysis.

Each report shows the requests it made and how long it took. Token data is cached on disk (never more than 24 hours). Wallet requests are never cached. Finished analyses stay in memory for an hour, and each visitor can run 10 analyses an hour.

## Method

### Signs on the day you bought

The purchase day `D` is the day of the first buy found in the wallet's trades. A sign may only use data dated up to `D − 1`. Each sign is visible, not seen, or can't check:

| Sign | Rule |
|---|---|
| Holder count falling | The change in holders over the 14 days before `D`. It fires at Sentinel's measured `holders_14d` threshold (`data/thresholds.json`). It can't be checked if the holder history starts later than 14 days before `D`. |
| Price already falling against SOL | The token's move minus SOL's move over the 14 days before `D`. It fires at Sentinel's measured `price_vs_sol_14d` threshold. |
| Liquidity being pulled | In the first buy's pool, over the 30 days before `D`. There is no measured threshold for this sign, so it counts only when more USD was removed than added. CoinGecko has these events only from 24 June 2026 and only for some exchanges; otherwise it can't be checked. |
| AVOID.NET recorded an event | An event on the token's AVOID.NET timeline with an exact day in the 30 days before `D`. Events dated only to a month or a year are not counted. |
| AVOID.NET page already existed | The page's creation date is before `D`. |

Each loss also shows the price against SOL 7 and 30 days after the purchase, and to today.

**Today only.** The top-10 holders' share, mint authority, freeze authority and the deployer's share are known only as of today. They are shown in a box labelled "today", are never marked as visible on the day you bought, and are never counted in the repeated signs.

Thresholds and sign code come from Sentinel (`hindsight/src/signals.ts` is copied from Sentinel with only a header comment added; `data/thresholds.json` is copied unchanged).

### Profit and loss, holdings, share card

- **Meme tokens:** every token in the PnL except SOL, staked SOL and stablecoins. CoinGecko's realized and unrealized figures are shown as given.
- **The watch button** opens `https://avoid-sentinel-production.up.railway.app/#/watch?add=<mint1>,<mint2>,…` with the meme tokens currently held (up to 25).
- **The share card** is drawn on a canvas in the browser and saved as a PNG. Totals are given as ranges (for example "a gain of $2M–$5M"). The address and exact amounts never appear, and it says "Data by CoinGecko API".

### Against holding SOL

- **Positions:** the 10 tokens with the most USD put in.
- **"Your trades":** USD from sales, plus tokens bought and not sold valued at today's daily price.
- **The SOL side:**
  - Each buy's USD buys SOL at that day's price.
  - When the wallet sells a share of its tokens, the SOL side sells the same share of its SOL on the same day.
  - The remainder is valued today.
- **Transferred-in tokens:** sales are matched only up to the wallet's own buys.
- **Left out:** trades CoinGecko marks as anomalous, and positions where not every trade was found (shown with `*`, outside the totals).

## Limits

- **Coverage:**
  - Solana only, and only trades CoinGecko indexes.
  - Older purchases are mostly "can't check", because holder and liquidity history does not reach back far enough.
- **Depth:**
  - In depth: 10 losses and 10 positions.
  - Listed: up to 300 tokens.
  - Read: the first 1,500 tokens of a very busy wallet. Wallet-wide totals still come from CoinGecko.
- **Not counted:** fees and network costs.
- **No "clear dead tokens" button:** this would need a signed transaction. It was left out on purpose, because Hindsight never asks the wallet to sign anything.
- It describes what happened. It is not a prediction and not financial advice.

## Privacy

- **Not stored:** wallets people look up are never written to disk or logs. Wallet requests skip the disk cache.
- **In memory, then dropped:** a finished analysis is kept for one hour. Rate limiting keeps IP addresses for an hour.
- **Phantom:** connecting only reads the public address. Nothing is signed.
- **The API key:** used only on the server and never sent to the browser. The tests check this.

## Run it

```bash
npm ci
cp .env.example .env      # add COINGECKO_PRO_API_KEY
npm start                 # http://localhost:3000
npm run analyze -- 7GBD3t2xWGbu9xhQP9r81EEbwhFvSp3Si4ki4gi7Sss6   # one analysis in the terminal
npm test && npm run typecheck
```

**Settings:** `PORT`, `COINGECKO_PRO_API_KEY`, `HINDSIGHT_DATA_DIR` (optional; the token cache goes in `<dir>/api`).

**HTTP API:**
- `GET /api/analysis?wallet=<address>` starts an analysis or reports its progress (`202 {status:"running", progress}`), then returns `200 {status:"done", analysis}`.
- A bad address gets 400, too many analyses get 429, and a busy server gets 503.
- `GET /api/health` gives the limits.

**Code:**
- `hindsight/src/calc.ts`: PnL, the SOL comparison and timing.
- `hindsight/src/dating.ts`: the dated signs and repeated signs. Both are tested in `hindsight/test/`.
- `analyze.ts`: one analysis.
- `server.ts`: the HTTP server.
- `hindsight/web/`: the page.
- `engine/`: the shared data engine, copied from AVOID Sentinel unchanged (see `engine/VERSION`).

## Attribution

Data provided by [CoinGecko](https://www.coingecko.com/en/api). Records from [AVOID.NET](https://avoid.net). Raw API responses are never committed, and nothing stored is older than 24 hours.

## Licence

MIT. See `LICENSE`.
