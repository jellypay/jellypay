import { COIN, COIN_DECIMALS, COIN_NAME, COIN_PROGRAM, COIN_SYMBOL } from '../launch'

/** 'jellypay' is only on the list once the coin is switched on in launch.ts. */
export type TokenId = 'jelly' | 'jellyt' | 'jellypay' | 'sol' | 'usdc'

export interface Token {
  id: TokenId
  symbol: string
  name: string
  /** For SOL this is the wrapped mint, used only to look up a price. */
  mint: string
  decimals: number
  program: 'native' | 'spl' | 'token-2022'
}

/**
 * The only tokens JellyPay will build a payment for. Links carry an id from
 * this list, never a mint address, so a link cannot swap in a copycat coin.
 */
export const TOKENS: Token[] = [
  { id: 'jelly', symbol: 'JELLYJELLY', name: 'jelly-my-jelly', mint: 'FeR8VBqNRSUD5NtXAj2n3j1dAHkZHfyDktKuLXD4pump', decimals: 6, program: 'spl' },
  { id: 'jellyt', symbol: 'JELLYT', name: 'JellyTerminal', mint: 'FYgaJcuqXyL7RWdpgUHcxc2Lx74hDUyhuvEAAMv8pump', decimals: 6, program: 'token-2022' },
  ...(COIN ? [{ id: 'jellypay' as const, symbol: COIN_SYMBOL, name: COIN_NAME, mint: COIN, decimals: COIN_DECIMALS, program: COIN_PROGRAM }] : []),
  { id: 'sol', symbol: 'SOL', name: 'Solana', mint: 'So11111111111111111111111111111111111111112', decimals: 9, program: 'native' },
  { id: 'usdc', symbol: 'USDC', name: 'USD Coin', mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6, program: 'spl' },
]

export const tokenById = (id: string | null | undefined) => TOKENS.find((t) => t.id === id)
export const getToken = (id: TokenId) => tokenById(id)!

export type Prices = Partial<Record<TokenId, number>>

const JUPITER = `https://lite-api.jup.ag/price/v3?ids=${TOKENS.map((t) => t.mint).join(',')}`
const KEEP_MS = 8000
let cached: { at: number; prices: Promise<Prices> } | null = null

async function readPrices(url: string): Promise<Prices> {
  const res = await fetch(url, { signal: AbortSignal.timeout(6000) })
  if (!res.ok) throw new Error(`Prices unavailable (${res.status})`)
  const data = (await res.json()) as Record<string, { usdPrice?: number } | null>
  const out: Prices = {}
  for (const t of TOKENS) {
    const p = data[t.mint]?.usdPrice
    if (typeof p === 'number' && Number.isFinite(p) && p > 0) out[t.id] = p
  }
  if (!Object.keys(out).length) throw new Error('Prices unavailable')
  return out
}

/** Our own shared copy first, then Jupiter directly. Never a guess: no price beats a wrong one. */
export function fetchPrices(): Promise<Prices> {
  if (cached && Date.now() - cached.at < KEEP_MS) return cached.prices
  const prices = readPrices('/api/prices').catch(() => readPrices(JUPITER))
  const entry = { at: Date.now(), prices }
  cached = entry
  prices.catch(() => { if (cached === entry) cached = null })
  return prices
}
