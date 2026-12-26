/**
 * Fill these in when they are real. While one is empty, nothing about it is
 * shown on the page or shipped in the page's code.
 */

/** The X account, without the @. */
export const X_HANDLE: string = 'usejellypay'

/** The public copy of this code. Update it whenever the site changes, so people can check they match. */
export const CODE_URL = 'https://github.com/jellypay/jellypay'

/** The JellyPay coin. Filled in by `node scripts/launch.mjs ADDRESS`, which reads the rest from Solana. */
export const COIN: string = 'FTd7eGndbcfKzSdqMZNjmv7waeoLQHr7evQm7LXMpump'
export const COIN_SYMBOL: string = 'JELLYPAY'
export const COIN_NAME: string = 'JellyPay'
export const COIN_DECIMALS: number = 6
export const COIN_PROGRAM: 'spl' | 'token-2022' = 'token-2022'

/**
 * Added to every payment made through JellyPay, so anyone can list them all on Solana. It holds no money and
 * nobody has a key for it: it is worked out from the word "jellypay", and lib.test.ts checks that.
 */
export const PAY_TAG: string = 'HoDGY9YfSMNGVSSf6VTch9tnQpczc9bYFC6WqnDmf7kc'
/** The public list of those payments. */
export const PAYMENTS_URL = `https://explorer.solana.com/address/${PAY_TAG}`

/** Gift cards for real shops. The page is always at #spend. This puts it in the menu and on the front page. */
export const CARDS_ON: boolean = false

/** The Jelly Market. The page is always at #market. This puts it in the menu and on the front page. */
export const MARKET_ON: boolean = false

/** Paying store orders, in beta. The page is always at #order. This puts it in the menu and on the front page. */
export const ORDERS_ON: boolean = true

/** Sending cash. The page is always at #cash. This puts it in the menu, and in the front page's first lines when orders are on too. */
export const CASH_ON: boolean = false

/** Splitting a bill. The page is always at #split. This puts it in the menu and on the front page. */
export const SPLIT_ON: boolean = true
