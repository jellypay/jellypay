import { AddressLookupTableAccount, Keypair, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js'
import { TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PAY_TAG } from '../launch'
import { usdToUnits } from './amount'
import { buildCardPayment, getQuote } from './cardpay'
import { CHARITIES, GIFT_MAX, GIFT_MIN_LAMPORTS, OUR_GIFTS } from './charities'
import { getToken } from './tokens'

const sol = getToken('sol'), jelly = getToken('jelly'), goal = { token: sol, price: 60 }, JUP = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'
const me = Keypair.generate().publicKey, units = 100_000_000n
afterEach(() => { vi.unstubAllGlobals() })

/** Stands in for the swap service: one JELLY is worth 2 cents, one SOL 60 dollars. */
const swaps = (cleanup = true) => {
  const urls: string[] = []
  vi.stubGlobal('fetch', async (u: string) => {
    urls.push(String(u))
    const q = new URL(u).searchParams, out = (Number(q.get('amount')) / 1e6) * 0.02 / 60 * 1e9
    const ix = (programId: string) => ({ programId, data: '', accounts: [{ pubkey: me.toBase58(), isSigner: true, isWritable: true }] })
    return new Response(JSON.stringify(String(u).includes('/quote?') ? { inAmount: q.get('amount'), outAmount: String(Math.floor(out)), otherAmountThreshold: String(Math.floor(out * 0.99)) }
      : { setupInstructions: [], swapInstruction: ix(JUP), cleanupInstruction: cleanup ? ix(TOKEN_PROGRAM_ID.toBase58()) : null, addressLookupTableAddresses: [] }))
  })
  return urls
}
const chain = (arrives: bigint) => ({
  getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 9 }),
  getAccountInfo: async () => ({ lamports: 500 }),
  simulateTransaction: async () => ({ value: { err: null, logs: [], unitsConsumed: 1000, accounts: [{ lamports: 500 + Number(arrives), data: ['', 'base64'] }] } }),
}) as never
const steps = (tx: VersionedTransaction): TransactionInstruction[] => TransactionMessage.decompile(tx.message, { addressLookupTableAccounts: [] as AddressLookupTableAccount[] }).instructions

describe('charities', () => {
  it.each(CHARITIES)('$name has a real wallet address and a page to check it on', (c) => {
    expect(new PublicKey(c.sol).toBase58()).toBe(c.sol)
    expect(PublicKey.isOnCurve(new PublicKey(c.sol).toBytes())).toBe(true)
    expect(c.page).toMatch(/^https:\/\//)
    expect(c.registered).toMatch(/\d{7}/)
  })
  it('never lists one twice', () => expect(new Set(CHARITIES.flatMap((c) => [c.id, c.sol, c.page])).size).toBe(CHARITIES.length * 3))
  it('only shows gifts with a full receipt', () => { for (const g of OUR_GIFTS) expect(g.signature).toMatch(/^[1-9A-HJ-NP-Za-km-z]{80,90}$/) })
  it('can price every size of gift', () => { expect(usdToUnits('2', 60, 9)).toBeGreaterThan(GIFT_MIN_LAMPORTS); expect(usdToUnits(String(GIFT_MAX), 60, 9)).toBeTruthy() })
})

describe('giving', () => {
  const to = CHARITIES[0].sol
  it('asks for a swap to SOL that covers the gift', async () => {
    const urls = swaps(), q = await getQuote(jelly, units, 0.02, 40, goal)
    expect(urls[0]).toContain(`outputMint=${sol.mint}`)
    expect(BigInt(q.route!.otherAmountThreshold)).toBeGreaterThanOrEqual(units)
    expect(Number(q.spend) / 1e6 * 0.02).toBeLessThan(6 * 1.03) // A $6 gift, plus the room for price moves.
  })
  it('swaps, unwraps, then sends the exact amount to the charity', async () => {
    swaps()
    const quote = await getQuote(jelly, units, 0.02, 40, goal), { tx } = await buildCardPayment(chain(units), { from: me, to, units, quote, price: 0.02, goal }), ran = steps(tx), last = ran.at(-1)!
    expect(ran.slice(2).map((i) => i.programId.toBase58())).toEqual([JUP, TOKEN_PROGRAM_ID.toBase58(), SystemProgram.programId.toBase58()])
    expect(last.keys.map((k) => [k.pubkey.toBase58(), k.isSigner])).toEqual([[me.toBase58(), true], [to, false], [PAY_TAG, false]])
    expect(last.data.readBigUInt64LE(4)).toBe(units)
  })
  it('sends SOL as it is, with no swap', async () => {
    const urls = swaps(), quote = await getQuote(sol, units, 60, 40, goal)
    expect(quote).toEqual({ token: sol, spend: units })
    expect(steps((await buildCardPayment(chain(units), { from: me, to, units, quote, price: 60, goal })).tx)).toHaveLength(3)
    expect(urls).toEqual([])
  })
  it('tags a gift card payment too, on the transfer', async () => {
    const usdc = getToken('usdc'), shop = Keypair.generate().publicKey, money = Buffer.alloc(165)
    money.writeBigUInt64LE(5_000_000n, 64)
    const paid = { ...(chain(0n) as object), simulateTransaction: async () => ({ value: { err: null, logs: [], unitsConsumed: 1000, accounts: [{ lamports: 1, data: [money.toString('base64'), 'base64'] }] } }) } as never
    const { tx } = await buildCardPayment(paid, { from: me, to: shop.toBase58(), units: 5_000_000n, quote: { token: usdc, spend: 5_000_000n } })
    const last = steps(tx).at(-1)!
    expect(last.data[0]).toBe(12)
    expect(last.keys.at(-1)).toMatchObject({ isSigner: false, isWritable: false })
    expect(last.keys.at(-1)!.pubkey.toBase58()).toBe(PAY_TAG)
  })
  it('stops when the swap would leave the SOL wrapped, or the charity short', async () => {
    swaps(false)
    const quote = await getQuote(jelly, units, 0.02, 40, goal), pay = (arrives: bigint) => buildCardPayment(chain(arrives), { from: me, to, units, quote, price: 0.02, goal })
    await expect(pay(units)).rejects.toThrow(/unexpected/)
    swaps()
    await expect(pay(units - 1n)).rejects.toThrow(/exact/)
  })
})
