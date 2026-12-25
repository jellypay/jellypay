import {
  ACCOUNT_SIZE,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
} from '@solana/spl-token'
import {
  Connection,
  PublicKey,
  SystemProgram,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js'
import { PAY_TAG } from '../launch'
import { parseUnits, unitsToNumber } from './amount'
import { rpcFetch } from './rpc'
import { fetchPrices, getToken, TOKENS, type Prices, type Token, type TokenId } from './tokens'

const MEMO_PROGRAM = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')

export const connectionConfig = {
  commitment: 'confirmed' as const,
  fetch: rpcFetch as typeof fetch,
}

export class PayError extends Error {}

/** Marks a transfer as made through JellyPay. It only sits there to be read: it can't sign, receive or change anything. */
export const tagPayment = (transfer: TransactionInstruction) => {
  transfer.keys.push({ pubkey: new PublicKey(PAY_TAG), isSigner: false, isWritable: false })
  return transfer
}

const programOf = (t: Token) => (t.program === 'token-2022' ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID)
const ataOf = (t: Token, owner: PublicKey) =>
  getAssociatedTokenAddressSync(new PublicKey(t.mint), owner, true, programOf(t))

export type Balances = Record<TokenId, bigint>

export async function fetchBalances(connection: Connection, owner: PublicKey): Promise<Balances> {
  const infos = await connection.getMultipleAccountsInfo(
    TOKENS.map((t) => (t.program === 'native' ? owner : ataOf(t, owner))),
  )
  return Object.fromEntries(
    TOKENS.map((t, i) => {
      const info = infos[i]
      if (!info) return [t.id, 0n]
      if (t.program === 'native') return [t.id, BigInt(info.lamports)]
      // A token account stores its amount as a little-endian u64 at byte 64.
      const d = info.data
      return [t.id, d.length >= ACCOUNT_SIZE ? new DataView(d.buffer, d.byteOffset, d.length).getBigUint64(64, true) : 0n]
    }),
  ) as Balances
}

export interface PaymentInput {
  from: PublicKey
  to: PublicKey
  token: Token
  units: bigint
  note?: string
  reference?: PublicKey
  /** A second key to find it by: the market's is the same every time for one buyer and one listing. */
  receipt?: PublicKey
}

export function buildInstructions({ from, to, token, units, note, reference, receipt }: PaymentInput): TransactionInstruction[] {
  const out: TransactionInstruction[] = []
  if (note) out.push(new TransactionInstruction({ programId: MEMO_PROGRAM, keys: [], data: Buffer.from(note, 'utf8') }))

  let transfer: TransactionInstruction
  if (token.program === 'native') {
    transfer = SystemProgram.transfer({ fromPubkey: from, toPubkey: to, lamports: units })
  } else {
    const mint = new PublicKey(token.mint)
    const program = programOf(token)
    const dest = ataOf(token, to)
    out.push(createAssociatedTokenAccountIdempotentInstruction(from, dest, to, mint, program))
    transfer = createTransferCheckedInstruction(ataOf(token, from), mint, dest, from, units, token.decimals, [], program)
  }
  tagPayment(transfer)
  if (receipt) transfer.keys.push({ pubkey: receipt, isSigner: false, isWritable: false })
  // Solana Pay convention: a throwaway key on the transfer makes the payment findable later.
  if (reference) transfer.keys.push({ pubkey: reference, isSigner: false, isWritable: false })
  out.push(transfer)
  return out
}

/** Catches the costly mistakes: paying yourself, a coin's address, or a program. */
export async function checkRecipient(connection: Connection, from: PublicKey, to: PublicKey) {
  if (from.equals(to)) throw new PayError('That is your own wallet. Enter someone else’s address.')
  if (!PublicKey.isOnCurve(to.toBytes())) throw new PayError('That address is not a personal wallet, so money sent there could be lost.')
  const info = await connection.getAccountInfo(to)
  if (info && !info.owner.equals(SystemProgram.programId))
    throw new PayError('That is a coin or program address, not a wallet. Money sent there would be lost.')
}

export async function preparePayment(connection: Connection, input: PaymentInput) {
  await checkRecipient(connection, input.from, input.to)
  const latest = await connection.getLatestBlockhash('confirmed')
  const tx = new VersionedTransaction(
    new TransactionMessage({
      payerKey: input.from,
      recentBlockhash: latest.blockhash,
      instructions: buildInstructions(input),
    }).compileToV0Message(),
  )
  // Servers can be a moment apart. Let the test run use its own blockhash so a good payment isn't refused.
  const sim = await connection.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' })
  if (sim.value.err) throw new PayError(explainFailure(sim.value.err, sim.value.logs ?? [], input.token))
  return { tx, lastValidBlockHeight: latest.lastValidBlockHeight }
}

export function explainFailure(err: unknown, logs: string[], token: Token): string {
  const text = JSON.stringify(err) + logs.join('\n')
  if (/InsufficientFundsForRent/.test(text)) return 'This would leave a wallet below Solana’s minimum balance of about 0.0009 SOL. Try a different amount.'
  if (/AccountNotFound|InvalidAccountForFee|InsufficientFundsForFee/.test(text)) return 'You need a little SOL in your wallet to cover the network fee.'
  if (/insufficient lamports/.test(text)) return 'Not enough SOL to cover this payment and its network fee.'
  if (/insufficient funds|InvalidAccountData|could not find account/i.test(text)) return `You don’t have enough ${token.symbol} for this payment.`
  return 'Solana would reject this payment, so nothing was sent. Check the amount and try again.'
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** "unknown" is deliberate: never report a failure we have not seen on chain. */
export async function waitForPayment(connection: Connection, signature: string, lastValidBlockHeight: number) {
  for (let i = 0; i < 60; i++) {
    try {
      const { value } = await connection.getSignatureStatuses([signature], { searchTransactionHistory: true })
      const s = value[0]
      if (s?.err) return 'failed' as const
      if (s?.confirmationStatus === 'confirmed' || s?.confirmationStatus === 'finalized') return 'confirmed' as const
      if (!s && i % 5 === 4 && (await connection.getBlockHeight('confirmed')) > lastValidBlockHeight + 20) return 'unknown' as const
    } catch {
      // A dropped poll says nothing about the payment. Keep checking.
    }
    await sleep(1500)
  }
  return 'unknown' as const
}

export interface Received {
  signature: string
  token: TokenId
  units: bigint
}

interface TokenBalance { mint: string; owner?: string; uiTokenAmount: { amount: string } }
export interface ChainTransaction {
  meta: { err: unknown; preBalances: number[]; postBalances: number[]; preTokenBalances?: TokenBalance[] | null; postTokenBalances?: TokenBalance[] | null } | null
  transaction: { message: { accountKeys: { pubkey: string }[] } }
}

/**
 * Reads a transaction straight from the RPC. web3.js 1.x rejects the newer
 * transaction versions, which would make a real payment look like it never came.
 */
export async function getTransaction(connection: Connection, signature: string): Promise<ChainTransaction | null> {
  const res = await rpcFetch(connection.rpcEndpoint, {
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'getTransaction',
      params: [signature, { encoding: 'jsonParsed', commitment: 'confirmed', maxSupportedTransactionVersion: 255 }],
    }),
  })
  const body = await res.json()
  if (body.error) throw new Error(body.error.message)
  return body.result
}

/** What `to` actually gained in this transaction, from chain balances and not from any label. */
export function receivedIn(tx: ChainTransaction, to: string, signature: string): Received | null {
  const meta = tx.meta
  if (!meta || meta.err) return null
  for (const t of TOKENS) {
    if (t.program === 'native') continue
    const sum = (list: TokenBalance[] | null | undefined) =>
      (list ?? []).filter((b) => b.owner === to && b.mint === t.mint).reduce((n, b) => n + BigInt(b.uiTokenAmount.amount), 0n)
    const gained = sum(meta.postTokenBalances) - sum(meta.preTokenBalances)
    if (gained > 0n) return { signature, token: t.id, units: gained }
  }
  const i = tx.transaction.message.accountKeys.findIndex((k) => k.pubkey === to)
  const lamports = i < 0 ? 0 : meta.postBalances[i] - meta.preBalances[i]
  return lamports > 0 ? { signature, token: 'sol', units: BigInt(lamports) } : null
}

/**
 * paid: covers the amount asked for. short: does not.
 * received: arrived too long ago to judge a dollar amount by today's price.
 */
export type Verdict = 'paid' | 'short' | 'received'
export type Payment = Received & { verdict: Verdict }

interface Asked { token: TokenId | 'any'; unit: 'usd' | 'token'; amount: string }

/** Coin prices move between paying and checking, so allow a small gap. */
const PRICE_GAP = 0.05
const FRESH_SECONDS = 180

export function judge(asked: Asked, got: Received, prices: Prices, ageSeconds: number): Verdict {
  if (asked.unit === 'token') return got.units >= (parseUnits(asked.amount, getToken(got.token).decimals) ?? 0n) ? 'paid' : 'short'
  const price = prices[got.token]
  if (!price) throw new Error('No price to check this payment against')
  const share = (unitsToNumber(got.units, getToken(got.token).decimals) * price) / Number(asked.amount)
  if (share >= 1 - PRICE_GAP) return 'paid'
  return ageSeconds > FRESH_SECONDS && share >= 0.5 ? 'received' : 'short'
}

/** The best payment made against a request. Links can be edited, so the amount is always checked. */
export async function findPayment(
  connection: Connection,
  req: Asked & { reference: string; to: string },
): Promise<Payment | null> {
  const sigs = await connection.getSignaturesForAddress(new PublicKey(req.reference), { limit: 10 }, 'confirmed')
  let best: Payment | null = null
  let prices: Prices | null = null
  for (const s of sigs) {
    if (s.err) continue
    const tx = await getTransaction(connection, s.signature)
    const got = tx && receivedIn(tx, req.to, s.signature)
    if (!got || (req.token !== 'any' && got.token !== req.token)) continue
    prices ??= req.unit === 'usd' ? await fetchPrices() : {}
    const verdict = judge(req, got, prices, s.blockTime ? Date.now() / 1000 - s.blockTime : 0)
    if (verdict !== 'short') return { ...got, verdict }
    best ??= { ...got, verdict }
  }
  return best
}

export const symbolOf = (id: TokenId) => getToken(id).symbol
