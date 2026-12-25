import { PublicKey } from '@solana/web3.js'
import { expect, it } from 'vitest'
import priceServer from '../../api/prices.js?raw'
import shopCheck from '../../public/jellypay-verify.mjs?raw'
import { COIN, COIN_NAME, COIN_SYMBOL, X_HANDLE } from '../launch'
import { TOKENS } from './tokens'

it('the coin is empty, or complete and listed once', () => {
  if (!COIN) return expect(TOKENS.some((t) => t.id === 'jellypay')).toBe(false)
  expect(new PublicKey(COIN).toBase58()).toBe(COIN)
  expect(COIN_NAME && COIN_SYMBOL).toBeTruthy()
  expect(TOKENS.filter((t) => t.mint === COIN).map((t) => t.id)).toEqual(['jellypay'])
})

it('the price server and the shops’ check know the same coins as checkout', () => {
  const rows = (code: string) =>
    [...code.replace(/\r/g, '').matchAll(/^ {2}'?([1-9A-HJ-NP-Za-km-z]{32,44})'?(?:: \['(\w+)', (\d+)\])?,/gm)].map((m) => m.slice(1))
  expect(rows(priceServer).map(([mint]) => mint).sort()).toEqual(TOKENS.map((t) => t.mint).sort())
  expect(rows(shopCheck).sort()).toEqual(
    TOKENS.filter((t) => t.program !== 'native').map((t) => [t.mint, t.id, String(t.decimals)]).sort(),
  )
})

it('the X name is empty, or a name X allows', () => expect(X_HANDLE).toMatch(/^([A-Za-z0-9_]{1,15})?$/))
