import { ASSOCIATED_TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createTransferCheckedInstruction, getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { AddressLookupTableAccount, ComputeBudgetProgram, Connection, PublicKey, SystemProgram, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js'
import { unitsToNumber } from './amount'
import { PayError, tagPayment } from './pay'
import { getToken, type Token } from './tokens'

/**
 * Pays in any coin with one approval: swap to what the receiver takes, then send them the
 * exact amount, in a single transaction. If either half fails, neither happens.
 */
const JUPITER = 'https://lite-api.jup.ag/swap/v1'
/**
 * In percent. `room`: how far the price may move while paying. `spare`: how far over the card's price a quote
 * may land. `loss`: refuse a swap that returns this much less than the coin's listed price says it should.
 * A new coin moves faster and its listed price lags, so ours gets more of each. What isn't used comes back as the coin they take.
 */
const limits = (t: Token) => (t.id === 'jellypay' ? { room: 5, spare: 3, loss: 10 } : { room: 1, spare: 1, loss: 5 })
export const roomFor = (t: Token) => limits(t).room
const USDC = new PublicKey(getToken('usdc').mint)
/** What the receiver takes, and its price in dollars. Card shops take USDC. Charities take SOL. */
export interface Goal { token: Token; price: number }
const DOLLARS: Goal = { token: getToken('usdc'), price: 1 }
/** The only programs a payment may touch, whatever the swap service sends back. */
const ALLOWED = new Set([ComputeBudgetProgram.programId, ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, SystemProgram.programId].map(String).concat('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'))

interface JupiterQuote { inAmount: string; outAmount: string; otherAmountThreshold: string }
/** What it takes in the buyer's coin. No route is needed when they already hold what the receiver takes. */
export interface Quote { token: Token; spend: bigint; route?: JupiterQuote }

async function jupiter(path: string, init?: RequestInit) {
  let res: Response
  try { res = await fetch(JUPITER + path, { ...init, signal: AbortSignal.timeout(12_000) }) } catch { throw new PayError('Couldn’t get a price. Check your connection and try again.') }
  if (res.status === 429) throw new PayError('Too many price checks at once. Wait a few seconds and try again.')
  const body = await res.json().catch(() => null)
  if (!res.ok || !body || body.error) throw new PayError('This coin can’t be swapped to dollars right now. Pick another one.')
  return body
}

export async function getQuote(token: Token, units: bigint, price: number | undefined, maxAccounts = 40, goal = DOLLARS): Promise<Quote> {
  if (token.id === goal.token.id) return { token, spend: units }
  if (!price) throw new PayError(`Live prices aren’t loading for ${token.symbol}. Try again in a moment.`)
  const { room, spare, loss } = limits(token), aim = BigInt(1000 + spare * 3)
  const each = goal.price / 10 ** goal.token.decimals
  const fair = ((Number(units) * each) / price) * 10 ** token.decimals
  let spend = BigInt(Math.ceil(fair * (1 + room / 100)))
  // Not every coin can be quoted backwards from a price, so close in on the smallest amount that is sure to cover it.
  for (let i = 0; i < 5; i++) {
    const route: JupiterQuote = await jupiter(`/quote?inputMint=${token.mint}&outputMint=${goal.token.mint}&amount=${spend}&slippageBps=${room * 100}&maxAccounts=${maxAccounts}`)
    const least = BigInt(route.otherAmountThreshold)
    if (least <= 0n) break
    if (least >= units && least * 100n <= units * BigInt(100 + spare)) {
      const worth = (unitsToNumber(spend, token.decimals) * price) / each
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

const amountAt = (d?: Buffer) => (d && d.length >= 72 ? Buffer.from(d).readBigUInt64LE(64) : 0n)
const amountIn = (data?: string[]) => amountAt(Buffer.from(data?.[0] ?? '', 'base64'))

interface Job { from: PublicKey; units: bigint; quote: Quote; price?: number }

export async function buildCardPayment(connection: Connection, p: Job & { to: string; goal?: Goal }) {
  const to = new PublicKey(p.to)
  if (!PublicKey.isOnCurve(to.toBytes()) || to.equals(p.from)) throw new PayError('That address can’t be paid safely, so nothing was sent.')
  return build(connection, p, to, p.goal ?? DOLLARS)
}

/** Only the first half: the coin becomes at least this much USDC, and it stays in the same wallet. */
export async function buildSwap(connection: Connection, p: Job) {
  if (!p.quote.route) throw new PayError('This is already in dollars, so there is nothing to swap.')
  return build(connection, p, null, DOLLARS)
}

async function build(connection: Connection, p: Job, to: PublicKey | null, goal: Goal) {
  const { token } = p.quote, native = goal.token.program === 'native'
  const mine = getAssociatedTokenAddressSync(USDC, p.from), theirs = to ? getAssociatedTokenAddressSync(USDC, to) : mine
  const pay = !to ? [] : native ? [tagPayment(SystemProgram.transfer({ fromPubkey: p.from, toPubkey: to, lamports: p.units }))]
    : [createAssociatedTokenAccountIdempotentInstruction(p.from, theirs, to, USDC), tagPayment(createTransferCheckedInstruction(mine, USDC, theirs, p.from, p.units, 6))]
  let quote = p.quote

  // Some routes touch too many accounts to fit in one transaction with the payment. Ask for a smaller one.
  // If the price moves during the test run, or an exchange on the way is broken, start again from a fresh quote, twice at most.
  const sizes = [40, 28, 20]
  for (let n = 0, again = 0; n < sizes.length;) {
    if (n || again) quote = await getQuote(token, p.units, p.price, sizes[n], goal)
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
    // Swapped SOL arrives wrapped, and closing that account is what unwraps it. Without that step the gift would come out of the payer's own SOL.
    if (native && quote.route && !after.length) throw new PayError('The swap service sent something unexpected, so nothing was sent. Try again.')
    // When paying in USDC, closing the leftover wrapped SOL account comes last, so the payment is made first.
    const steps = native ? [...before, ...after, ...pay] : [...before, ...pay, ...after]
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

    const watch = native && to ? to : theirs
    const start = native || !to ? await connection.getAccountInfo(watch, 'confirmed') : null
    const had = native ? BigInt(start?.lamports ?? 0) : amountAt(start?.data)
    const sim = await connection.simulateTransaction(trial, { sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed', accounts: { encoding: 'base64', addresses: [watch.toBase58()] } })
    if (sim.value.err) {
      const text = JSON.stringify(sim.value.err) + (sim.value.logs ?? []).join('\n')
      const why = explain(text, token), broken = why === REJECTED
      if (quote.route && (broken || MOVED.test(text)) && again++ < 2) {
        if (broken && n < sizes.length - 1) n++ // A smaller route usually goes through different exchanges.
        continue
      }
      throw new PayError(why)
    }
    const landed = sim.value.accounts?.[0]
    if (!to && amountIn(landed?.data) - had < p.units) throw new PayError('A test run of the swap came up short, so nothing was sent. Try again.')
    if (to && (native ? BigInt(landed?.lamports ?? 0) - had < p.units : amountIn(landed?.data) !== p.units)) throw new PayError('A test run didn’t pay the exact price, so nothing was sent. Try again.')
    return { tx: make(Math.min(1_400_000, Math.ceil((sim.value.unitsConsumed ?? 1_000_000) * 1.3) + 10_000)), lastValidBlockHeight: latest.lastValidBlockHeight, quote }
  }
  throw new PayError(`${token.symbol} can’t be swapped and paid in one go right now. Pick another coin.`)
}

/** The buyer has seen one amount. A new one this much higher has to be shown again before they pay it. */
export const jumped = (now: Quote, seen: Quote) => now.spend * 100n > seen.spend * BigInt(101 + roomFor(now.token))

export const quoteDollars = (q: Quote, price?: number) => (price ? unitsToNumber(q.spend, q.token.decimals) * price : null)
