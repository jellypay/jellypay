import { Connection, PublicKey } from '@solana/web3.js'
import { expect, it } from 'vitest'
// @ts-expect-error The server file is plain JavaScript.
import { orderPath } from '../../api/dollars.js'
import { buildSwap, getQuote } from './cardpay'
import { buildDollarPayment, checkTerms, costUnits, LASO_WALLET, type Kind, type Terms } from './dollars'
import { connectionConfig, fetchBalances, getTransaction } from './pay'
import { PUBLIC_RPC } from './rpc'
import { fetchPrices, TOKENS, type TokenId } from './tokens'

// Read-only: asks Laso for real prices, and test-runs payments from wallets that made recent trades. Nothing is signed or sent.
const c = new Connection(PUBLIC_RPC, connectionConfig), person = { id: '5551234567', first: 'Jane', last: 'Doe' }
const ask = async (kind: Kind, cents: number): Promise<Terms> => {
  const r = await (await fetch(`https://laso.finance${orderPath({ kind, cents, person: kind === 'paypal' ? { ...person, id: 'jane@example.com' } : person })}`)).json()
  return { resource: r.resource, accepts: r.accepts.find((a: { network: string }) => a.network.startsWith('solana:')) }
}
async function holder(id: TokenId, need: bigint) {
  const token = TOKENS.find((t) => t.id === id)!, seen = new Set<string>()
  const sigs = (await c.getSignaturesForAddress(new PublicKey(token.mint), { limit: 300 })).filter((x) => !x.err)
  for (let i = 0; i < sigs.length; i += 4) for (const t of await Promise.all(sigs.slice(i, i + 4).map((s) => getTransaction(c, s.signature).catch(() => null)))) for (const o of [t?.transaction.message.accountKeys[0].pubkey, ...(t?.meta?.postTokenBalances ?? []).filter((b) => b.mint === token.mint).map((b) => b.owner)]) {
    if (!o || seen.has(o) || !PublicKey.isOnCurve(o)) continue
    seen.add(o)
    const b = await fetchBalances(c, new PublicKey(o))
    if (b[id] >= need && b.sol > 10_000_000n) return new PublicKey(o)
  }
  throw new Error(`No wallet found with enough ${id}`)
}

it.each([['card', 500], ['card', 2753], ['card', 20_000], ['link', 1000], ['link', 5777], ['link', 20_000], ['venmo', 500], ['venmo', 4713], ['paypal', 20_000]] as [Kind, number][])('Laso still charges what we show for %s %i', async (kind, cents) => {
  expect(checkTerms(await ask(kind, cents), kind, cents, PublicKey.default)).toBeInstanceOf(PublicKey)
}, 30_000)
it('Laso’s wallet can receive USDC', async () => expect((await fetchBalances(c, new PublicKey(LASO_WALLET))).usdc).toBeGreaterThan(0n), 30_000)
it('Solana accepts the payment', async () => {
  const from = await holder('usdc', costUnits('card', 500)), { tx } = await buildDollarPayment(c, from, await ask('card', 500), 'card', 500)
  const sim = await c.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true })
  console.log('payment:', tx.serialize().length, 'bytes,', sim.value.unitsConsumed, 'units')
  expect(sim.value.err).toBeNull()
}, 90_000)
it.each(['jelly', 'jellypay'] as TokenId[])('Solana accepts the swap from %s', async (id) => {
  const token = TOKENS.find((t) => t.id === id)!, price = (await fetchPrices())[id], units = costUnits('card', 500)
  const from = await holder(id, ((await getQuote(token, units, price)).spend * 12n) / 10n)
  const { tx } = await buildSwap(c, { from, units, quote: await getQuote(token, units, price), price })
  console.log(id, 'swap:', tx.serialize().length, 'bytes')
  expect(tx.serialize().length).toBeLessThanOrEqual(1232)
}, 90_000)
