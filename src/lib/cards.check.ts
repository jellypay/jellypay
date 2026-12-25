import { AddressLookupTableAccount, Connection, Keypair, PublicKey, TransactionMessage } from '@solana/web3.js'
import { expect, it } from 'vitest'
import { usdToUnits } from './amount'
import { buildCardPayment, getQuote } from './cardpay'
import { CHARITIES } from './charities'
import { connectionConfig, fetchBalances, getTransaction } from './pay'
import { PUBLIC_RPC } from './rpc'
import { fetchPrices, TOKENS } from './tokens'

const c = new Connection(PUBLIC_RPC, connectionConfig)
const UNITS = 5_050_000n

// The buyer gets plain words. This shows what Solana really said.
const simulate = c.simulateTransaction.bind(c) as (...a: unknown[]) => ReturnType<typeof c.simulateTransaction>
c.simulateTransaction = (async (...a: unknown[]) => { const r = await simulate(...a); if (r.value.err) console.log('Solana said', JSON.stringify(r.value.err), r.value.logs?.slice(-6)); return r }) as typeof c.simulateTransaction

/** Real wallets that hold a coin, found in its recent trades. Used for test runs only: nothing is signed or sent. */
async function holderOf(id: (typeof TOKENS)[number]['id'], need: bigint) {
  const token = TOKENS.find((t) => t.id === id)!
  const near = new PublicKey(token.program === 'native' ? TOKENS[1].mint : token.mint)
  const sigs = (await c.getSignaturesForAddress(near, { limit: 400 })).filter((x) => !x.err), seen = new Set<string>()
  for (let i = 0; i < sigs.length; i += 4) {
    const txs = await Promise.all(sigs.slice(i, i + 4).map((s) => getTransaction(c, s.signature).catch(() => null)))
    for (const owner of txs.flatMap((t) => [t?.transaction.message.accountKeys[0].pubkey, ...(t?.meta?.postTokenBalances ?? []).filter((b) => b.mint === token.mint).map((b) => b.owner)])) {
      if (!owner || seen.has(owner) || !PublicKey.isOnCurve(owner)) continue
      seen.add(owner)
      const b = await fetchBalances(c, new PublicKey(owner))
      if (b[id] >= need && b.sol > (id === 'sol' ? need : 0n) + 10_000_000n) return new PublicKey(owner)
    }
  }
  throw new Error(`Found nobody holding enough ${token.symbol} to try this with`)
}

it.each(TOKENS.map((t) => t.id))('mainnet accepts a $5.05 card paid in %s, in one transaction', async (id) => {
  const token = TOKENS.find((t) => t.id === id)!
  const from = await holderOf(id, ((await getQuote(token, UNITS, (await fetchPrices())[id])).spend * 12n) / 10n)
  const price = (await fetchPrices())[id]
  const quote = await getQuote(token, UNITS, price) // Fresh, like the page gets just before paying.
  const { tx, quote: used } = await buildCardPayment(c, { from, to: Keypair.generate().publicKey.toBase58(), units: UNITS, quote, price })
  const size = tx.serialize().length, dollars = (Number(used.spend) / 10 ** token.decimals) * price!
  const tables = await Promise.all(tx.message.addressTableLookups.map(async (l) => (await c.getAddressLookupTable(l.accountKey)).value as AddressLookupTableAccount))
  const ran = TransactionMessage.decompile(tx.message, { addressLookupTableAccounts: tables }).instructions.length
  console.log(id, 'costs', dollars.toFixed(3), 'size', size, 'steps', ran)
  expect(size).toBeLessThanOrEqual(1232)
  // Never past the room for price moves plus the most a swap may lose, by the listed price.
  expect(dollars).toBeLessThan(id === 'jellypay' ? (5.05 * 1.03) / 0.95 / 0.9 : 5.05 * 1.07)
}, 55_000)

it.each(TOKENS.map((t, i) => [t.id, CHARITIES[i % CHARITIES.length]] as const))('mainnet accepts a $5 gift paid in %s', async (id, charity) => {
  const token = TOKENS.find((t) => t.id === id)!, before = await fetchPrices(), goalAt = (sol: number) => ({ token: TOKENS.find((t) => t.id === 'sol')!, price: sol })
  const from = await holderOf(id, ((await getQuote(token, usdToUnits('5', before.sol!, 9)!, before[id], 40, goalAt(before.sol!))).spend * 12n) / 10n)
  const prices = await fetchPrices(), units = usdToUnits('5', prices.sol!, 9)!, goal = goalAt(prices.sol!)
  const { tx, quote } = await buildCardPayment(c, { from, to: charity.sol, units, quote: await getQuote(token, units, prices[id], 40, goal), price: prices[id], goal })
  const dollars = (Number(quote.spend) / 10 ** token.decimals) * prices[id]!
  console.log(id, 'to', charity.name, 'costs', dollars.toFixed(3), 'size', tx.serialize().length)
  expect(tx.serialize().length).toBeLessThanOrEqual(1232)
  expect(dollars).toBeLessThan(id === 'jellypay' ? (5 * 1.03) / 0.95 / 0.9 : 5 * 1.07)
}, 55_000)

it('says so when the wallet doesn’t have enough', async () => {
  const token = TOKENS[0], price = (await fetchPrices())[token.id], quote = await getQuote(token, UNITS, price)
  await expect(buildCardPayment(c, { from: Keypair.generate().publicKey, to: Keypair.generate().publicKey.toBase58(), units: UNITS, quote, price })).rejects.toThrow(/SOL|enough/)
}, 55_000)
