import { getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { Connection, Keypair, PublicKey } from '@solana/web3.js'
import { expect, it } from 'vitest'
// @ts-expect-error Plain JavaScript that runs on the server.
import { askSolana } from '../../api/rpc.js'
import { MARKET_COINS } from './market-rules'
import { connectionConfig, fetchBalances, getTransaction, preparePayment } from './pay'
import { PUBLIC_RPC } from './rpc'
import { getToken } from './tokens'

const c = new Connection(PUBLIC_RPC, connectionConfig)

// Reads only. A dry run asks Solana whether it would accept the payment, and sends nothing.
it.each(MARKET_COINS)('mainnet accepts a market payment in %s, and the server can read what it needs', async (id) => {
  const token = getToken(id), seen = new Set<string>()
  const sigs = (await c.getSignaturesForAddress(new PublicKey(token.mint), { limit: 200 })).filter((x) => !x.err)
  for (const s of sigs) {
    const tx = await getTransaction(c, s.signature).catch(() => null)
    for (const b of tx?.meta?.postTokenBalances ?? []) {
      if (b.mint !== token.mint || !b.owner || seen.has(b.owner) || !PublicKey.isOnCurve(b.owner)) continue
      seen.add(b.owner)
      const from = new PublicKey(b.owner), bal = await fetchBalances(c, from)
      if (bal[id] < 1000n || bal.sol < 5_000_000n) continue
      const { tx: built } = await preparePayment(c, { from, to: Keypair.generate().publicKey, token, units: 1000n, receipt: Keypair.generate().publicKey, reference: Keypair.generate().publicKey })
      expect(built.serialize().length).toBeLessThan(1232)

      const holding = getAssociatedTokenAddressSync(new PublicKey(token.mint), from, true, token.program === 'spl' ? TOKEN_PROGRAM_ID : TOKEN_2022_PROGRAM_ID).toBase58()
      const { info } = (await askSolana('getAccountInfo', [holding, { encoding: 'jsonParsed', commitment: 'confirmed' }])).value.data.parsed
      expect(info).toMatchObject({ mint: token.mint, owner: b.owner, tokenAmount: { amount: expect.stringMatching(/^\d+$/) } })
      const found = await askSolana('getSignaturesForAddress', [holding, { limit: 20, commitment: 'confirmed' }])
      expect(found[0]).toMatchObject({ signature: expect.any(String), err: found[0].err })
      const real = await askSolana('getTransaction', [s.signature, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 255 }])
      expect(real).toMatchObject({ blockTime: expect.any(Number), meta: { err: null, postTokenBalances: expect.arrayContaining([expect.objectContaining({ mint: token.mint, owner: b.owner })]) } })
      expect(real.transaction.message.accountKeys[0]).toMatchObject({ pubkey: expect.any(String), signer: true })
      return
    }
  }
  throw new Error(`Found nobody holding ${token.symbol} to try this with`)
}, 60_000)
