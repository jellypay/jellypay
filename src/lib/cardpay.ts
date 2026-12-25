import { ASSOCIATED_TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { AddressLookupTableAccount, ComputeBudgetProgram, Connection, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js'
import { unitsToNumber } from './amount'
import { PayError } from './pay'
import { getToken, type Token } from './tokens'

/**
 * Pays a dollar price in any coin with one approval: swap to USDC, then send the
 * exact price, in a single transaction. If either half fails, neither happens.
 */
const JUPITER = 'https://lite-api.jup.ag/swap/v1'
/**
 * In percent. `room`: how far the price may move while paying. `spare`: how far over the card's price a quote
 * may land. `loss`: refuse a swap that returns this much less than the coin's listed price says it should.
 * A new coin moves faster and its listed price lags, so ours gets more of each. What isn't used comes back as USDC.
 */
const limits = (t: Token) => (t.id === 'jellypay' ? { room: 5, spare: 3, loss: 10 } : { room: 1, spare: 1, loss: 5 })
export const roomFor = (t: Token) => limits(t).room
const USDC = new PublicKey(getToken('usdc').mint)
/** The only programs a payment may touch, whatever the swap service sends back. */
const ALLOWED = new Set([ComputeBudgetProgram.programId, ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, SystemProgram.programId].map(String).concat('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'))

interface JupiterQuote { inAmount: string; outAmount: string; otherAmountThreshold: string }
/** What it takes in the buyer's coin. No route is needed when they already pay in USDC. */
export interface Quote { token: Token; spend: bigint; route?: JupiterQuote }

async function jupiter(path: string, init?: RequestInit) {
  let res: Response
  try { res = await fetch(JUPITER + path, { ...init, signal: AbortSignal.timeout(12_000) }) } catch { throw new PayError('Couldn’t get a price. Check your connection and try again.') }
  if (res.status === 429) throw new PayError('Too many price checks at once. Wait a few seconds and try again.')
  const body = await res.json().catch(() => null)
  if (!res.ok || !body || body.error) throw new PayError('This coin can’t be swapped to dollars right now. Pick another one.')
  return body
}

export async function getQuote(token: Token, units: bigint, price: number | undefined, maxAccounts = 40): Promise<Quote> {
  if (token.id === 'usdc') return { token, spend: units }
  if (!price) throw new PayError(`Live prices aren’t loading for ${token.symbol}. Try again in a moment.`)
  const { room, spare, loss } = limits(token), aim = BigInt(1000 + spare * 3)
  const fair = (Number(units) / 1e6 / price) * 10 ** token.decimals
  let spend = BigInt(Math.ceil(fair * (1 + room / 100)))
  // Not every coin can be quoted backwards from a price, so close in on the smallest amount that is sure to cover it.
  for (let i = 0; i < 5; i++) {
    const route: JupiterQuote = await jupiter(`/quote?inputMint=${token.mint}&outputMint=${USDC}&amount=${spend}&slippageBps=${room * 100}&maxAccounts=${maxAccounts}`)
    const least = BigInt(route.otherAmountThreshold)
    if (least <= 0n) break
    if (least >= units && least * 100n <= units * BigInt(100 + spare)) {
      const worth = unitsToNumber(spend, token.decimals) * price * 1e6
      if (Number(route.outAmount) < worth * (1 - loss / 100)) throw new PayError(`Swapping this much ${token.symbol} right now would lose more than ${loss}%. Try again in a moment, or pick another coin.`)
      return { token, spend, route }
    }
    spend = (spend * units * aim) / (least * 1000n) + 1n
  }
  throw new PayError(`The ${token.symbol} price is moving too fast. Try again in a moment.`)
}

interface RawInstruction { programId: string; data: string; accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[] }
const revive = (i: RawInstruction) => new TransactionInstruction({
  programId: new PublicKey(i.programId), data: Buffer.from(i.data, 'base64'),
  keys: i.accounts.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })),
})

/** The buyer is the only person who may have to sign, and only known programs may run. */
export function checkInstructions(list: TransactionInstruction[], from: PublicKey) {
  for (const i of list)
    if (!ALLOWED.has(i.programId.toBase58()) || i.keys.some((k) => k.isSigner && !k.pubkey.equals(from))) throw new PayError('The swap service sent something unexpected, so nothing was sent. Try again.')
}

const MOVED = /6001|0x1771|Slippage/i, REJECTED = 'Solana would reject this payment, so nothing was sent. Try again.'
function explain(text: string, token: Token) {
  if (MOVED.test(text)) return 'The price moved while you were paying. Nothing was spent. Try again.'
  if (/insufficient lamports|InsufficientFundsForRent|InsufficientFundsForFee|InvalidAccountForFee|AccountNotFound/.test(text)) return 'You need about 0.005 SOL in your wallet for Solana’s fees.'
  if (/insufficient funds|0x1\b/i.test(text)) return `You don’t have enough ${token.symbol} for this.`
  return REJECTED
}

const amountIn = (data?: string[]) => { const d = Buffer.from(data?.[0] ?? '', 'base64'); return d.length >= 72 ? d.readBigUInt64LE(64) : 0n }

export async function buildCardPayment(connection: Connection, p: { from: PublicKey; to: string; units: bigint; quote: Quote; price?: number }) {
  const to = new PublicKey(p.to), { token } = p.quote
  if (!PublicKey.isOnCurve(to.toBytes()) || to.equals(p.from)) throw new PayError('The card store gave an address we can’t pay safely. Nothing was sent.')
  const mine = getAssociatedTokenAddressSync(USDC, p.from), theirs = getAssociatedTokenAddressSync(USDC, to)
  const pay = [createAssociatedTokenAccountIdempotentInstruction(p.from, theirs, to, USDC), createTransferCheckedInstruction(mine, USDC, theirs, p.from, p.units, 6)]
  let quote = p.quote

  // Some routes touch too many accounts to fit in one transaction with the payment. Ask for a smaller one.
  // If the price moves during the test run, or an exchange on the way is broken, start again from a fresh quote, twice at most.
  const sizes = [40, 28, 20]
  for (let n = 0, again = 0; n < sizes.length;) {
    if (n || again) quote = await getQuote(token, p.units, p.price, sizes[n])
    let before: TransactionInstruction[] = [], after: TransactionInstruction[] = [], tables: AddressLookupTableAccount[] = [], fee = 50_000
    if (quote.route) {
      const s = await jupiter('/swap-instructions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ quoteResponse: quote.route, userPublicKey: p.from.toBase58(), wrapAndUnwrapSol: true }) })
      before = [...(s.setupInstructions ?? []), s.swapInstruction].map(revive)
      after = s.cleanupInstruction ? [revive(s.cleanupInstruction)] : []
      const asked = (s.computeBudgetInstructions ?? []).map(revive).find((i: TransactionInstruction) => i.data[0] === 3)
      if (asked) fee = Math.min(Number(asked.data.readBigUInt64LE(1)), 2_000_000)
      const keys = (s.addressLookupTableAddresses ?? []).map((k: string) => new PublicKey(k))
      if (keys.length) tables = (await connection.getMultipleAccountsInfo(keys)).flatMap((a, i) => (a ? [new AddressLookupTableAccount({ key: keys[i], state: AddressLookupTableAccount.deserialize(a.data) })] : []))
    }
    // Closing the leftover wrapped SOL account comes last, so the payment is made first.
    const steps = [...before, ...pay, ...after]
    checkInstructions(steps, p.from)
    const latest = await connection.getLatestBlockhash('confirmed')
    const make = (limit: number) => new VersionedTransaction(new TransactionMessage({
      payerKey: p.from, recentBlockhash: latest.blockhash,
      instructions: [ComputeBudgetProgram.setComputeUnitLimit({ units: limit }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: fee }), ...steps],
    }).compileToV0Message(tables))
    const trial = make(1_400_000)
    let size = Infinity
    try { size = trial.serialize().length } catch { /* Too big to even write down. */ }
    if (size > 1232) { if (!quote.route) break; n++; continue }

    const sim = await connection.simulateTransaction(trial, { sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed', accounts: { encoding: 'base64', addresses: [theirs.toBase58()] } })
    if (sim.value.err) {
      const text = JSON.stringify(sim.value.err) + (sim.value.logs ?? []).join('\n')
      const why = explain(text, token), broken = why === REJECTED
      if (quote.route && (broken || MOVED.test(text)) && again++ < 2) {
        if (broken && n < sizes.length - 1) n++ // A smaller route usually goes through different exchanges.
        continue
      }
      throw new PayError(why)
    }
    if (amountIn(sim.value.accounts?.[0]?.data) !== p.units) throw new PayError('A test run didn’t pay the exact price, so nothing was sent. Try again.')
    return { tx: make(Math.min(1_400_000, Math.ceil((sim.value.unitsConsumed ?? 1_000_000) * 1.3) + 10_000)), lastValidBlockHeight: latest.lastValidBlockHeight, quote }
  }
  throw new PayError(`${token.symbol} can’t be swapped and paid in one go right now. Pick another coin.`)
}

/** The buyer has seen one amount. A new one this much higher has to be shown again before they pay it. */
export const jumped = (now: Quote, seen: Quote) => now.spend * 100n > seen.spend * BigInt(101 + roomFor(now.token))

export const quoteDollars = (q: Quote, price?: number) => (price ? unitsToNumber(q.spend, q.token.decimals) * price : null)
