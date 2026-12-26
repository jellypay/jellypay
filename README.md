# JellyPay

Pay with jelly at checkout. This is all the code behind https://jellypay.fun.

## Check it yourself

- **Your money goes straight to the person you pay.** The payment is built in `buildInstructions` in `src/lib/pay.ts`: one transfer from your wallet to theirs. No JellyPay wallet and no JellyPay fee appear anywhere in this code.
- **We never see your keys.** Your own wallet shows every payment and asks you to approve it. JellyPay never asks for a seed phrase, so anyone who does is not us.
- **Every payment can be looked up.** Payments and gifts made on jellypay.fun since about 16:00 UTC on 25 December 2026 carry a public tag, `HoDGY9YfSMNGVSSf6VTch9tnQpczc9bYFC6WqnDmf7kc`. [Look it up on Solana](https://explorer.solana.com/address/HoDGY9YfSMNGVSSf6VTch9tnQpczc9bYFC6WqnDmf7kc) to list them. Nobody has a key for it, so never send money to it. Anyone can copy the tag onto their own transaction, so open a payment before you count it.
- **The live site is built from this code.** With Node 24, run `npm ci --legacy-peer-deps` and `npm run build`. The files in `dist/assets` should have the same names and contents as the ones jellypay.fun loads. The names change whenever the code does.
- **There is one JellyPay coin:** `FTd7eGndbcfKzSdqMZNjmv7waeoLQHr7evQm7LXMpump`

JellyPay is an independent project. It is not run or approved by JellyJelly or Jelly Terminal. Payments on Solana can't be undone.

## How it works

Checkout with JELLYPAY, JELLYJELLY, JELLYT, SOL or USDC on Solana. Payments go from the customer's wallet to the shop's; JellyPay holds nothing. The server code is three small functions: `api/prices.js`, a shared 10 second price cache, `api/rpc.js`, the private Solana connection, and `api/cards.js`, which orders gift cards.

- `npm run dev`: http://localhost:5183
- `npm test`: unit tests. `npm run test:live`: read-only checks against Solana mainnet.
- `npm run build`: static site in `dist/`

`public/jellypay.js` is the button shops embed. `public/jellypay-verify.mjs` is the server check they must run before shipping goods.

## Switching on the X link and the JellyPay coin

Both live in `src/launch.ts` and stay out of the page, and its code, while they are empty.

- X link: put the name in `X_HANDLE`, without the @.
- Coin: run `node scripts/launch.mjs CONTRACT_ADDRESS`. Copy the address from the launch page, never type it. The script reads the name, ticker and type from Solana, refuses a coin whose rules could break payments, and adds it to the page, checkout, the price server and the shops' check.

Then run `npm test` and `npm run test:live`, commit and redeploy.

## Gift cards

`#spend` sells US gift cards from Bitrefill for any coin JellyPay takes. One transaction swaps the coin to USDC and pays Bitrefill the exact price. If either half fails, neither happens. JellyPay never holds the money or the code.

- `CARDS_ON` in `src/launch.ts` puts it in the menu and on the front page. The page itself always works at `#spend`.
- To add a shop, put its Bitrefill id and limits in both `src/lib/cards.ts` and `api/cards.js`. `npm test` fails if they differ.
- `public/bitrefill-client.json` names JellyPay to Bitrefill. Orders stop working if it moves.
- Bitrefill allows 30 requests a minute. Past that, buyers are told the store is busy. Ask Bitrefill for more before a big launch.

## Splitting a bill

`#split` turns a line like "dinner 84 with sam jo kim" into one link for everyone. Friends pick their name and pay their share straight to the person who paid. Names stay in the link, after the `#`, so they reach neither a server nor Solana. Each payment carries the bill's key and a key for that share, which is how the page knows who has paid. `SPLIT_ON` in `src/launch.ts` puts it in the menu and on the front page.

## Store orders and cash

`#order` pays a store order and `#cash` sends someone dollars, both with any coin JellyPay takes. [Laso Finance](https://docs.laso.finance) makes the card or sends the cash, and JellyPay adds no fee.

- Store orders are in beta and go up to $50. `ORDERS_ON` in `src/launch.ts` puts them in the menu and on the front page, and `CASH_ON` does the same for cash, which is built but not switched on. Both pages always work at their links.
- There are two approvals. The first swaps the coin to USDC inside the payer's own wallet. The second pays Laso the exact price in USDC with [x402](https://www.x402.org), and Laso covers Solana's fee. Paying in USDC skips the first.
- `src/lib/dollars.ts` refuses to pay unless the address, coin and price are the ones it expects. If Laso changes its address, `LASO_WALLET` has to be checked and updated by hand.
- Laso's payment format has no room for the JellyPay tag, so these payments aren't on the public list.
- `api/dollars.js` passes messages to Laso, because Laso doesn't take calls from other websites. Card numbers, names and sign-ins go through it and are never stored or logged.
- If an answer gets lost, the page looks the payment up on Solana before it says whether anyone was charged.
- Money that Laso took but couldn't use can be sent back to the payer's wallet from the same page.
- Limits are in both `src/lib/dollars.ts` and `api/dollars.js`. `npm test` fails if they differ.
- Set `LASO_PARTNER` in Vercel if Laso gives JellyPay a partner id. Without one, Laso limits how many new people can start in a day from one server.

## Charities

`#give` pays a charity with any coin JellyPay takes. One transaction swaps the coin to SOL and sends the exact amount to the charity. JellyPay takes nothing and never holds the money.

- The list is in `src/lib/charities.ts`. Each address comes from the charity's own website, linked next to it, and each charity is on an official register. They have not partnered with JellyPay or approved it.
- The team will give 50% of its JELLYPAY creator fees to these charities. After a gift is confirmed, add it to `OUR_GIFTS` so its receipt shows on the page.

## Jelly Market

The page at `#market` sells files made by holders: art, music, templates and guides. Buyers pay the seller directly in JELLYPAY, JELLYJELLY or JELLYT, and JellyPay takes nothing. It is built but not switched on.

- `MARKET_ON` in `src/launch.ts` puts it in the menu. The server needs the storage below, `MARKET_SECRET` (32 or more random letters) and `MARKET_OWNER` (the wallets that run it, separated by commas). Never change `MARKET_SECRET`: it is what recognises old payments.
- **How a file opens.** Each quote comes with a one-time key that only the server can make for that listing, buyer, coin and exact amount. It travels with the payment, so the server can read the payment back from Solana at any time and tell that it was paid in full. There is no list of buyers to lose. See `api/_market/market.js`.
- New listings wait until an owner approves them at `#market/desk`. To let them go straight up, set `REVIEW` to false in `api/_market/market.js`.
- The rules on file types, sizes and prices are in `src/lib/market-rules.js`. Zips and programs are not allowed, because that is how wallet drainers spread.
- **Storage** is the Cloudflare project in `files-worker/`: KV for the files, a D1 database for the list. Files upload and download through addresses that only the server can sign, and that run out in minutes. `FILES_URL` and `FILES_SECRET` in Vercel connect it, and the same `FILES_SECRET` is set on the Cloudflare project. To change the code, edit `files-worker/site/_worker.js`, then run `npx wrangler pages deploy --branch main` in `files-worker`.
- Free storage holds 1 GB and takes 1,000 files a day, shared with everything else on the Cloudflare account. New listings stop at 900 MB or 300 a day. Past a daily limit, storage stops until midnight UTC and nothing is charged or lost.
- To try it on your own computer, run `npx vite build` and then `node scripts/market-local.mjs`. It keeps files in a folder, but payments are real.

## Solana connection

Set `SOLANA_RPC_URL` in Vercel to your provider's address, then redeploy. It stays on the server. Add a spare after a comma if you have one. Without it, or if it is full or down, the app uses a public connection instead.

`/api/rpc` in a browser shows whether the private connection works: `{"private":true,...}`.

On a paid Helius plan you can set `VITE_RPC_URL` to a secure URL instead, so browsers call Helius directly and Vercel runs fewer functions. Never put a normal key there: it ships to the browser.
