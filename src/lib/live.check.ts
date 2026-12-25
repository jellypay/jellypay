import { TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { Connection, Keypair, PublicKey, type ParsedAccountData } from '@solana/web3.js'
import { expect, it } from 'vitest'
import { checkRecipient, connectionConfig, fetchBalances, findPayment, getTransaction, preparePayment, receivedIn } from './pay'
import { PUBLIC_RPC } from './rpc'
import { fetchPrices, getToken, TOKENS } from './tokens'

const c = new Connection(PUBLIC_RPC, connectionConfig)
const T = 50_000

const COINS = TOKENS.filter((t) => t.program !== 'native')

it('every coin on the list matches Solana', async () => {
  const { value } = await c.getMultipleParsedAccounts(COINS.map((t) => new PublicKey(t.mint)))
  expect(value.map((v) => [v?.owner.toBase58(), (v?.data as ParsedAccountData).parsed.info.decimals]))
    .toEqual(COINS.map((t) => [(t.program === 'spl' ? TOKEN_PROGRAM_ID : TOKEN_2022_PROGRAM_ID).toBase58(), t.decimals]))
}, T)

it('has a live price for every token', async () => { expect(Object.keys(await fetchPrices()).length).toBe(TOKENS.length) }, T)

it.concurrent('mainnet accepts a sol transfer to a brand new wallet', async () => {
  const token = getToken('sol')
  const sigs = (await c.getSignaturesForAddress(new PublicKey(getToken('jellyt').mint), { limit: 60 })).filter((x) => !x.err)
  for (const s of sigs) {
    const payer = (await getTransaction(c, s.signature))?.transaction.message.accountKeys[0].pubkey
    if (!payer) continue
    const from = new PublicKey(payer)
    const { sol } = await fetchBalances(c, from)
    if (sol < 10_000_000n) continue
    const pay = (units: bigint) => preparePayment(c, { from, to: Keypair.generate().publicKey, token, units, note: 'simulation', reference: Keypair.generate().publicKey })
    expect((await pay(1_000_000n)).tx.serialize().length).toBeLessThan(1232)
    await expect(pay(sol * 1000n)).rejects.toThrow(/Not enough SOL/)
    return
  }
  throw new Error('Found no wallet to try')
}, T)

// One coin at a time: the free server turns requests away when they all run together.
it.each(COINS.map((t) => t.id))('mainnet accepts a %s transfer to a brand new wallet', async (id) => {
  const token = getToken(id)
  const sigs = (await c.getSignaturesForAddress(new PublicKey(token.mint), { limit: 300 })).filter((x) => !x.err)
  const seen = new Set<string>(), errors = new Set<string>()
  let ran = 0
  for (let i = 0; i < sigs.length && !ran; i += 4) {
    const txs = await Promise.all(sigs.slice(i, i + 4).map((s) => getTransaction(c, s.signature).catch((e) => { errors.add(String(e)); return null })))
    for (const b of txs.flatMap((t) => t?.meta?.postTokenBalances ?? [])) {
      if (ran || b.mint !== token.mint || !b.owner || seen.has(b.owner) || BigInt(b.uiTokenAmount.amount) < 1000n || !PublicKey.isOnCurve(b.owner)) continue
      seen.add(b.owner)
      const from = new PublicKey(b.owner)
      const bal = await fetchBalances(c, from)
      if (bal[id] < 1000n || bal.sol < 5_000_000n) continue
      const { tx: built } = await preparePayment(c, { from, to: Keypair.generate().publicKey, token, units: 1000n, note: 'simulation', reference: Keypair.generate().publicKey })
      expect(built.serialize().length).toBeLessThan(1232)
      await expect(preparePayment(c, { from, to: Keypair.generate().publicKey, token, units: bal[id] * 1000n + 1n })).rejects.toThrow(/enough/)
      ran++
    }
  }
  console.log(id, 'successful txs', sigs.length, 'holders tried', seen.size, ...errors)
  if (!ran) throw new Error(`Found nobody holding ${token.symbol} to try this with`)
}, T)

it.concurrent('refuses to pay a coin address', async () => {
  await expect(checkRecipient(c, Keypair.generate().publicKey, new PublicKey(getToken('jellyt').mint))).rejects.toThrow(/lost/)
}, T)

it.concurrent('an unused request reads as unpaid', async () => {
  const k = () => Keypair.generate().publicKey.toBase58()
  expect(await findPayment(c, { reference: k(), to: k(), token: 'any', unit: 'usd', amount: '5' })).toBeNull()
}, T)

it.concurrent('reads payments from recent transactions of every version', async () => {
  const mint = getToken('jellyt').mint
  const sigs = (await c.getSignaturesForAddress(new PublicKey(mint), { limit: 1000 })).filter((x) => !x.err)
  const versions = new Set<string>()
  let gains = 0, read = 0
  for (let i = 0; i < Math.min(sigs.length, 160) && gains < 5; i += 4) {
    for (const t of await Promise.all(sigs.slice(i, i + 4).map((s) => getTransaction(c, s.signature)))) {
      expect(t?.meta).toBeTruthy()
      read++
      versions.add(String((t as { version?: unknown }).version))
      // Work the gains out a second way and compare.
      const net = new Map<string, bigint>()
      for (const [rows, sign] of [[t!.meta!.preTokenBalances, -1n], [t!.meta!.postTokenBalances, 1n]] as const)
        for (const b of rows ?? []) if (b.mint === mint && b.owner) net.set(b.owner, (net.get(b.owner) ?? 0n) + sign * BigInt(b.uiTokenAmount.amount))
      for (const [owner, n] of net) if (n > 0n) {
        const got = receivedIn(t!, owner, 'x')
        if (got?.token === 'jelly') continue // Gained both coins in one trade.
        expect(got).toEqual({ signature: 'x', token: 'jellyt', units: n })
        gains++
      }
    }
  }
  console.log('versions', [...versions].join(), 'read', read, 'gains checked', gains)
  expect(gains).toBeGreaterThan(0)
}, T)
