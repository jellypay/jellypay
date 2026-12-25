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

/** Gift cards for real shops. The page is always at #spend. This puts it in the menu and on the front page. */
export const CARDS_ON: boolean = false
