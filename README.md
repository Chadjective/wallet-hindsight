# Wallet Hindsight

**What did your meme coins really do for you?**

Paste a Solana wallet, or connect Phantom read-only. Wallet Hindsight reads the wallet's history from CoinGecko's on-chain API and shows, in plain words:

1. **Profit and loss per token, losses first.** CoinGecko's own figures, shown as given and never recalculated. Winners are folded below.
2. **What was visible on the day you bought.** For the 10 biggest losses: the warning signs that could be seen *on the day of the first purchase*, each one dated using only data from before that day. Signs with no dated data are marked "can't check" and are never counted.
3. **Repeated signs**, for example "Holder counts were already falling before 3 of your 5 biggest losses". Only dated signs are counted.
4. **Your current tokens**, each with a link to its [AVOID Sentinel](https://avoid-sentinel-production.up.railway.app/) brief, and one button to watch them all in Sentinel.
5. **Against simply holding SOL** (secondary): what the biggest trades came to, next to the same money put into SOL on the same days.
6. **A share card**: a downloadable PNG with the summary line and totals rounded to a range. It never shows the address or exact amounts.
7. **A trade chart for each token** (tap a token): the daily price over the holding window from CoinGecko's on-chain daily candles, your average buy price as a dashed line, the holding window shaded, and the dated warning signs marked in red on their dates.
8. **What Sentinel would have told you** (a what-if): for the 10 biggest losses and the 10 biggest wins, AVOID Sentinel's measured rules replayed day by day while the wallet held each token, the first day one fired, and what selling everything at that day's close would have come to against the actual result. Both sides are counted: warnings before a further fall and warnings on tokens that went on to rise. See below.
9. **Clear dead tokens** (Phantom): drop the dead tail. Burn and close token accounts worth under $0.01 to get their SOL deposits back, after a simulation. See below.

Every figure carries a numbered receipt: the request, when it was made, and the SHA-256 of the exact response.

It is part of the AVOID.NET family of entries for CoinGecko's Long Tail hackathon (Consumer track), alongside [Sentinel](https://avoid-sentinel-production.up.railway.app/), [Repeat Winners](https://repeat-winners-production.up.railway.app/) and [Long Tail Ledger](https://long-tail-ledger-production.up.railway.app/). It uses the shared AVOID.NET look (`hindsight/web/avoid-theme.css` and `avoid-theme.js`, copied unchanged), with light and dark themes. The footer also links to Long Tail Ledger's [Verify](https://long-tail-ledger-production.up.railway.app/#/verify) page.

**Live: https://wallet-hindsight-production.up.railway.app/** · Screenshots from the live site, 4 December 2026 (dark theme).

![Paste a wallet or connect Phantom read-only](docs/images/hindsight-home.png)
*Paste a wallet or connect Phantom read-only.*

<img src="docs/images/hindsight-how.png" width="49%" alt="How it works: every sign is dated using only data from before the day you bought"> <img src="docs/images/hindsight-clear.png" width="49%" alt="Clear dead tokens: get the SOL deposit back from worthless token accounts">

*Left: how it works: every sign is dated using only data from before the day you bought. Right: clear dead tokens: get the SOL deposit back from worthless token accounts.*

## Built for this hackathon

A new project, entered in the **Consumer** track only. All of the code in this repository was written for CoinGecko's Long Tail hackathon, starting on 3 December 2026 (see the commit history). [AVOID.NET](https://avoid.net), an existing crypto risk index, is used only as an outside data source (its public API for token pages and dated events), the same way CoinGecko is. Nothing here changes it, and the only thing taken from it is its colour and font settings, copied into the shared style file (`avoid-theme.css`). It shares a small data library (`engine/`, written on 3 December) and the visual style with the other AVOID.NET family entries, each a separate product in a different track: AVOID Sentinel (AI Agents), Long Tail Ledger (Analytics), Wallet Hindsight (Consumer) and Repeat Winners (Trading).

## Why it matters (Consumer track)

Most people who trade meme tokens remember the wins. Hindsight starts with the losses and asks a fair question: *what could have been seen on the day you bought?* It does not ask what is known now. Every sign is dated, so a later crash never gets presented as something that was visible earlier. The wording describes; it does not blame: "This sign was visible on the day you bought." There is nothing to install and, for the report, nothing to sign, because a wallet address is public and the page only reads it. The one optional action, clearing dead tokens, shows a simulation before Phantom asks for approval.

## The example wallet

The site offers a one-click example only when `HINDSIGHT_DEMO_WALLET` is set, and it is only ever set to our own wallet or one whose owner agreed to be shown. Hindsight never features a stranger's wallet. With it unset, people paste their own address or connect Phantom.

## How we use CoinGecko

| Endpoint | Used for |
|---|---|
| `GET /onchain/wallets/{wallet}/pnl?networks=solana` | Profit and loss per token, buy and sell counts (paginated, 300 per page) |
| `GET /onchain/wallets/{wallet}/balances` | Tokens currently held (for the watch button and brief links) |
| `GET /onchain/networks/solana/wallets/{wallet}/trades?token=&from=&to=` | The day of the first purchase, its pool, and each buy and sell (30 days per request) |
| `GET /onchain/networks/solana/tokens/{token}/info` | Listing (`coingecko_coin_id`), plus today's top-10 share, mint and freeze authority |
| `GET /onchain/networks/solana/tokens/{token}/holders_chart` | Holder counts before the purchase |
| `GET /onchain/networks/solana/pools/{pool}/liquidity_events` | Liquidity added and removed in the month before the purchase |
| `GET /coins/{id}/market_chart?days=max&interval=daily` | Daily prices of listed tokens, and of SOL |
| `GET /onchain/networks/solana/tokens/{token}/ohlcv/day` | Daily closes of tokens that are not listed; the trade chart (paged back with `before_timestamp`) |
| `GET /onchain/networks/solana/pools/{pool}/ohlcv/day?token=` | The trade chart, from the pool of the first buy, when the token's own series starts after the purchase |
| `GET /onchain/simple/networks/solana/token_price/{addresses}` | Clear dead tokens: the price of each token the wallet holds (30 per request, up to 300 tokens) |

From AVOID.NET: `GET /api/v1/lookup?address=` and `GET /api/v1/investigations/{slug}` (public, no key). These give each token's page, its creation date and its exactly dated events.

Clear dead tokens also uses a Solana RPC node (`getTokenAccountsByOwner`, `getLatestBlockhash`, `simulateTransaction`, `getBalance`, `getFeeForMessage`); the public mainnet node unless `SOLANA_RPC_URL` is set.

**Cost of one analysis:**
- **Profit and loss:** 1 request per PnL page (up to 5).
- **Holdings and SOL:** 1 for balances and 1 for SOL's prices.
- **Per token examined:** for each loss and position (up to 10 of each, overlapping), 1 token-info request, 1 price-history request, 1 holders-chart request, up to 4 liquidity-event pages (only for purchases from 24 June 2026), and 1 trades request per 30-day window read.
- **Caps:** trade reading stops at the first buy for a loss, or once every buy and sell is found for a position. 18 windows per token, 3 pages of trades per window, 150 trade requests per analysis.

- **What Sentinel would have told you:** reuses the prices, SOL prices, trades and holder history already read. Extra: finishing the trade history of each loss (read only to the first buy for the signs), and, for each of the 10 biggest wins not already studied, 1 token-info, 1 price-history and 1 holders-chart request plus its trades; at most 100 extra trade requests per analysis. The report's cost line shows these separately ("… for Sentinel").

**Trade chart:** 1 to 6 OHLCV requests per token (CoinGecko returns about six months of daily candles per request), plus up to 6 for the first-buy pool when needed; cached for an hour. **Clear dead tokens:** 1 price request per 30 tokens held.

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

### Trade chart

- **Route:** `#/trade/<token>`. It reuses the report already loaded in the tab, so the wallet never goes in the URL. After a reload the report is gone and the screen asks you to open it again.
- **Window:** from 30 days before the first buy (further back, up to a year, to include an earlier dated sign) to 14 days after the last trade when everything was sold, otherwise to the latest price. Without a known first buy (only the biggest losses and positions are read in depth) it shows the whole history.
- **Prices:** daily closes from CoinGecko's on-chain candles for the token, or for the pool of the first buy when the token's own series (which follows its biggest pool today) starts later. Logarithmic scale when prices span more than 8x, said in words under the chart; a table view of every day is one tap away.
- **Marks:** only signs that were *visible on the day you bought*, placed on the last day of the data they use (AVOID.NET events and pages on their own dates). Red is used for these and nothing else.

### What Sentinel would have told you

- **Positions:** the 10 biggest losses and the 10 biggest wins by size of CoinGecko's result (realized + unrealized).
- **Rules:** Sentinel's three measured rules with their thresholds and directions from `data/thresholds.json`: `price_vs_sol_14d`, `from_peak_so_far` and `holders_14d`. They are evaluated with Sentinel's own `evaluateSignals` (`hindsight/src/signals.ts`), so `from_peak_so_far` does not fire once the price is already 90% below its peak, as in Sentinel.
- **Day by day, no look-ahead:** from the day of the first buy to the last sell (every trade found), or to today when CoinGecko says some is still held, or to the last trade found otherwise. On each day the price, SOL and holder series are cut at that day before any rule is computed (`rulesOn` in `hindsight/src/replay.ts`). Days that ended with nothing held, by the trades, are skipped.
- **Result per position:** the first day any rule fired (which rule, its value and threshold, with receipts), or "no warning while you held it", or "couldn't check" (no buy found, no daily prices, or the rules could be checked on fewer than half the days held).
- **The what-if, simplified:** everything held at the end of the warning day is sold at that day's daily close. Result = money from sells up to that day + tokens held × that close − money spent on buys up to that day. Fees, slippage, price impact and every trade after that day are ignored. The amount held is estimated from the wallet's trades, and only when every buy and sell CoinGecko counts was found; otherwise the report says it can't be estimated. It is set against CoinGecko's actual result for the token.
- **Summary, both sides:** how many warnings came before a further fall and how many on tokens that went on to rise (the warning day's close against the price at the end of the holding window), how many had no warning and how many couldn't be checked; then, where the amount could be estimated, how many what-ifs came out ahead (and by how much in all) and how many would have given up gains (and how much).
- **On the trade chart:** the warning day is a dashed line and a diamond at that day's close, in a different colour and shape from the numbered red buy-day signs, with its own legend entry and a card under the chart.
- **Tested** in `hindsight/test/replay.test.ts`: no look-ahead (a later peak, a later crash or later holder counts never fire a rule earlier; every day's rules equal the rules on data cut at that day), the what-if arithmetic, the summary counting of both sides, and "couldn't check".

### Clear dead tokens

*Drop the dead tail.* A gecko sheds its tail to get away and lives on without it. This lets you drop your dead tokens and get back the SOL they were holding.

- **What is offered:** token accounts whose whole balance is worth under $0.01 by CoinGecko's on-chain price (balance x price), and empty accounts ($0). Tokens CoinGecko has no price for are listed as "value unknown, not included" and are never offered. Frozen accounts, wrapped SOL, and accounts someone else may close are left out.
- **The transaction:** built in the browser by `hindsight/web/burn.js` (no extra library). It contains only SPL Token / Token-2022 `BurnChecked` (the checked form of burn, which also confirms the mint's decimals) and `CloseAccount` instructions for the ticked accounts. The wallet signs and pays the network fee; the rent deposit goes back to the wallet. Nothing is transferred to us or anyone else, there are no other instructions, and there is no fee to us. At most 8 accounts per transaction (and under Solana's 1,232-byte limit); more are split, each approved separately.
- **Checks before signing:** every message is decoded again and checked (one signer, the wallet; token programs only; burn or close only; only ticked accounts; exact burn amounts; rent to the wallet) before it is simulated or shown to Phantom. The server's simulate endpoint repeats the check and refuses anything else.
- **Simulation first:** the server runs `simulateTransaction` (no signature) and the page shows how much SOL comes back and the network fee. Signing needs a passing simulation and a ticked "I understand burning is permanent". Right before signing, each transaction is rebuilt with a fresh blockhash and simulated again.
- **Tested:** unit tests for the builder and the check (`hindsight/test/burn.test.ts`). During development the messages were also decoded with `@solana/web3.js` (not a dependency) and simulated on mainnet: all passed. The Phantom call itself (`signAndSendTransaction` with the message) was exercised only with a stand-in, not a real Phantom wallet.

## Limits

- **Coverage:**
  - Solana only, and only trades CoinGecko indexes.
  - Older purchases are mostly "can't check", because holder and liquidity history does not reach back far enough.
- **Depth:**
  - In depth: 10 losses and 10 positions.
  - Listed: up to 300 tokens.
  - Read: the first 1,500 tokens of a very busy wallet. Wallet-wide totals still come from CoinGecko.
- **Not counted:** fees and network costs.
- **What Sentinel would have told you** is a what-if, not advice: daily closes miss moves within a day, the sale ignores fees, slippage and price impact (large for thin meme pools), and it assumes no trade after the warning day. The rules come from a study of collapses, so they fire on winners too, and the report counts those. Holder history is often weekly and starts late, so the holder rule is often unavailable.
- **Clear dead tokens** is the only part that asks the wallet to sign, and only after a simulation and an explicit confirmation. Burning is permanent. Token-2022 accounts with extensions that block closing (for example withheld transfer fees) fail the simulation and cannot be signed.
- **Trade chart:** CoinGecko's daily candles miss moves within a day, and a token's history may start after an old purchase; the chart says so.
- It describes what happened. It is not a prediction and not financial advice.

## Privacy

- **Not stored:** wallets people look up are never written to disk or logs. Wallet requests skip the disk cache.
- **In memory, then dropped:** a finished analysis is kept for one hour. Rate limiting keeps IP addresses for an hour.
- **Phantom:** connecting for a report only reads the public address. Only "Clear dead tokens" asks for a signature, for the transaction shown.
- **Clear dead tokens:** the wallet travels in a POST body (never a URL), is used for the RPC and price requests, and is not logged or stored. Price requests skip the disk cache.
- **The API key:** used only on the server and never sent to the browser. The tests check this.

## Run it

```bash
npm ci
cp .env.example .env      # add COINGECKO_PRO_API_KEY
npm start                 # http://localhost:3000
npm run analyze -- <wallet address>   # one analysis in the terminal
npm test && npm run typecheck
```

**Settings:** `PORT`, `COINGECKO_PRO_API_KEY`, `HINDSIGHT_DATA_DIR` (optional; the token cache goes in `<dir>/api`), `SOLANA_RPC_URL` (optional; default the public mainnet node; may hold a provider key, never logged).

**HTTP API:**
- `GET /api/analysis?wallet=<address>` starts an analysis or reports its progress (`202 {status:"running", progress}`), then returns `200 {status:"done", analysis}`.
- A bad address gets 400, too many analyses get 429, and a busy server gets 503.
- `GET /api/chart?mint=&from=&to=&pool=` gives a token's daily candles for the trade chart (token data only; 120 an hour per visitor).
- `POST /api/dust/accounts` `{owner}`, `POST /api/dust/blockhash`, `POST /api/dust/simulate` `{owner, tx, accounts}` serve Clear dead tokens (120 an hour per visitor; the simulate endpoint refuses anything but burn/close).
- `GET /api/health` gives the limits.

**Code:**
- `hindsight/src/calc.ts`: PnL, the SOL comparison and timing.
- `hindsight/src/dating.ts`: the dated signs and repeated signs. Both are tested in `hindsight/test/`.
- `hindsight/src/replay.ts`: Sentinel's rules replayed while held, the what-if and its summary (tested in `hindsight/test/replay.test.ts`); `hindsight/web/sentinel-replay.js` shows it.
- `analyze.ts`: one analysis.
- `server.ts`: the HTTP server.
- `hindsight/web/`: the page. `trade.js` (chart logic) and `burn.js` (transaction builder and check) are pure modules, tested in `hindsight/test/trade.test.ts` and `burn.test.ts`; `hindsight/src/dust.ts` is the server side of Clear dead tokens.
- `engine/`: the shared data engine, copied from AVOID Sentinel (see `engine/VERSION`). One addition: `CoinGecko.poolOhlcv` for the trade chart.

## Attribution

Data provided by [CoinGecko](https://www.coingecko.com/en/api). Records from [AVOID.NET](https://avoid.net). Raw API responses are never committed, and nothing stored is older than 24 hours.

## Licence

MIT. See `LICENSE`.
