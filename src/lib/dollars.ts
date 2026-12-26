import { createTransferCheckedInstruction, getAssociatedTokenAddressSync } from '@solana/spl-token'
import { ComputeBudgetProgram, Connection, PublicKey, TransactionInstruction, TransactionMessage, VersionedTransaction } from '@solana/web3.js'
import { PayError } from './pay'
import { getToken } from './tokens'

/**
 * Real dollars, through Laso Finance: a one-time card for a store order, or cash for a friend.
 * It is paid in USDC from the payer's own wallet, and that same wallet is their Laso account.
 * api/dollars.js only passes messages along, because Laso doesn't take calls from other websites.
 */
export type Kind = 'card' | 'link' | 'venmo' | 'paypal'
export const LASO = 'Laso Finance', LASO_TERMS = 'https://laso.finance/user-agreement', LASO_HELP = 'support@laso.finance'

/** In dollars. Laso itself goes higher. This is our own ceiling while it's new, and lower on store orders while they're in beta. Keep in step with api/dollars.js. */
export const LIMITS: Record<Kind, [number, number]> = { card: [5, 50], link: [10, 200], venmo: [5, 200], paypal: [5, 200] }

/** Laso's published fees, rounded up to the cent as it does: none on cards, 4.8% on links, 4.9% on Venmo and PayPal, $1.50 at least. */
export const feeCents = (kind: Kind, cents: number) => (kind === 'card' ? 0 : Math.max(150, Math.ceil((cents * (kind === 'link' ? 48 : 49)) / 1000)))
export const costUnits = (kind: Kind, cents: number) => BigInt(cents + feeCents(kind, cents)) * 10_000n
/** Whole cents, so nothing is ever rounded after it was shown. */
export const toCents = (typed: string) => Math.round(Number(typed) * 100)

const USDC = getToken('usdc').mint
const NETWORK = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
/** Laso's own address. If it ever changes, paying stops until someone has checked the new one. */
export const LASO_WALLET = '3MZVk97x9SeRxbYpc3jhzRfU2fyA3emYutnqfn9kNfYX'
const MEMO = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr')

export interface Person { id: string; first: string; last: string }
export interface Terms { resource: unknown; accepts: { scheme: string; network: string; asset: string; payTo: string; amount: string; extra?: { feePayer?: string } } }

/** The wallet is about to be asked for exactly this, so everything has to be what was on screen. */
export function checkTerms(t: Terms, kind: Kind, cents: number, from: PublicKey) {
  const a = t?.accepts, sponsor = a?.extra?.feePayer
  if (!a || a.scheme !== 'exact' || a.network !== NETWORK || a.asset !== USDC || a.payTo !== LASO_WALLET || !sponsor || sponsor === from.toBase58())
    throw new PayError(`${LASO} changed how it takes payments, so we stopped. Nothing was sent.`)
  if (a.amount !== costUnits(kind, cents).toString()) throw new PayError(`${LASO} changed its price, so we stopped. Nothing was sent.`)
  return new PublicKey(sponsor)
}

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('')

/**
 * Laso's payment format allows these four steps and nothing else. Laso pays Solana's fee and adds its own signature,
 * so this can't be sent without it, and it can only ever move this exact amount to Laso.
 */
export async function buildDollarPayment(connection: Connection, from: PublicKey, terms: Terms, kind: Kind, cents: number) {
  const sponsor = checkTerms(terms, kind, cents, from), units = costUnits(kind, cents), mint = new PublicKey(USDC), to = new PublicKey(LASO_WALLET)
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)))
  const latest = await connection.getLatestBlockhash('confirmed')
  const tx = new VersionedTransaction(new TransactionMessage({
    payerKey: sponsor, recentBlockhash: latest.blockhash,
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 60_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1 }),
      createTransferCheckedInstruction(getAssociatedTokenAddressSync(mint, from), mint, getAssociatedTokenAddressSync(mint, to), from, units, 6),
      new TransactionInstruction({ programId: MEMO, keys: [], data: Buffer.from(nonce, 'utf8') }),
    ],
  }).compileToV0Message())
  const sim = await connection.simulateTransaction(tx, { sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' })
  if (sim.value.err) throw new PayError(/insufficient funds|0x1\b|InvalidAccountData|AccountNotFound/i.test(JSON.stringify(sim.value.err) + (sim.value.logs ?? []).join('\n'))
    ? 'There isn’t enough USDC in your wallet for this.' : 'Solana would reject this payment, so nothing was sent. Try again.')
  return { tx, nonce, lastValidBlockHeight: latest.lastValidBlockHeight }
}

/** What Laso reads: the terms it offered, with the signed payment. */
export const sealPayment = (terms: Terms, tx: VersionedTransaction) =>
  btoa(JSON.stringify({ x402Version: 2, resource: terms.resource, accepted: terms.accepts, payload: { transaction: Buffer.from(tx.serialize()).toString('base64') } }))

/** Every payment carries its own random note, so Solana can say whether it went through even when Laso's answer got lost. */
export async function findNonce(connection: Connection, from: PublicKey, nonce: string): Promise<string | null> {
  const list = await connection.getSignaturesForAddress(getAssociatedTokenAddressSync(new PublicKey(USDC), from), { limit: 10 }, 'confirmed')
  return list.find((s) => !s.err && s.memo?.includes(nonce))?.signature ?? null
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** A signature once it shows up, 'no' once it no longer can, or 'unknown' when Solana can't be asked. */
export async function settled(connection: Connection, from: PublicKey, nonce: string, lastValidBlockHeight: number, gap = 3000): Promise<{ signature: string } | 'no' | 'unknown'> {
  for (let i = 0; i < 40; i++) {
    try {
      // Read the height first. Asked the other way round, a payment landing in between would be missed.
      const over = (await connection.getBlockHeight('confirmed')) > lastValidBlockHeight + 10
      const signature = await findNonce(connection, from, nonce)
      if (signature) return { signature }
      if (over) return 'no'
    } catch { /* A dropped check says nothing about the payment. */ }
    await pause(gap)
  }
  return 'unknown'
}

const SAY: Record<string, string> = {
  busy: 'A lot of people are using this right now. Wait a minute and try again.',
  paused: `${LASO} has paused this for now. Try again later.`,
  country: `${LASO} can’t serve your country.`,
  frozen: `${LASO} has frozen this wallet’s account. Email ${LASO_HELP}.`,
  refused: `${LASO} turned the payment down and nothing was charged. Approvals run out after about a minute, so try again.`,
  proof: `${LASO} didn’t accept that sign-in. Try again.`,
  signin: 'Your sign-in ran out. Sign in again.',
  person: 'Check the name and the phone or email, then try again.',
}
export class DollarError extends PayError { constructor(readonly code: string) { super(SAY[code] ?? `Couldn’t reach ${LASO}. Try again in a moment.`) } }

async function ask<T>(body: object, wait = 20_000): Promise<T> {
  let res: Response
  try { res = await fetch('/api/dollars', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(wait) }) } catch { throw new DollarError('lost') }
  const out = await res.json().catch(() => null)
  if (!res.ok || !out) throw new DollarError(out?.error ?? 'lost')
  return out
}

export interface CardDetails { number: string; month: string; year: string; cvv: string; balance: number | null; billing: { name: string; street: string; city: string; state: string; zip: string } }
export interface StoreCard { id: string; dollars: number; at: number; ready: boolean; details?: CardDetails }
export type PayoutState = 'moving' | 'delayed' | 'complete' | 'failed'
/** What came back for the money. `token` opens the payer's Laso account for an hour and is only ever kept in memory. */
export interface Paid { token?: string; signature?: string; card?: string; link?: string; payout?: string; idCheck?: boolean }

interface Order { kind: Kind; cents: number; person?: Person }
export const getTerms = (o: Order) => ask<Terms>({ do: 'terms', ...o })
export const payLaso = (o: Order, payment: string) => ask<Paid>({ do: 'pay', ...o, payment, agreed: true }, 90_000)
export const readCard = (token: string, id: string) => ask<StoreCard>({ do: 'card', token, id })
export const readAccount = (token: string) => ask<{ cards: StoreCard[]; balance: number }>({ do: 'account', token })
export const readPayout = (token: string, id: string) => ask<{ state: PayoutState }>({ do: 'payout', token, id })
export const readIdCheck = (token: string) => ask<{ done: boolean; review?: string; url?: string }>({ do: 'idcheck', token })
/** Sends a stuck balance back. The key makes a second tap harmless. */
export const takeBack = (token: string, dollars: number, to: string, key: string) => ask<{ ok: true }>({ do: 'withdraw', token, dollars, to, key })

interface Challenge { domain: string; uri: string; version: string; nonce: string; issuedAt: string; expirationTime?: string; statement?: string; resources?: string[] }
/** The sign-in text, in the standard layout wallets recognise. It has to match what Laso rebuilds, letter for letter. */
export function signInText(c: Challenge, address: string) {
  const line = (label: string, v?: string) => (v ? [`${label}: ${v}`] : [])
  return [`${c.domain} wants you to sign in with your Solana account:`, address, '', ...(c.statement ? [c.statement, ''] : []),
    `URI: ${c.uri}`, `Version: ${c.version}`, `Chain ID: ${NETWORK.slice(7)}`, `Nonce: ${c.nonce}`, `Issued At: ${c.issuedAt}`,
    ...line('Expiration Time', c.expirationTime), ...(c.resources?.length ? ['Resources:', ...c.resources.map((r) => `- ${r}`)] : [])].join('\n')
}

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
export function base58(bytes: Uint8Array) {
  let n = BigInt(`0x${hex(bytes) || '0'}`), out = ''
  for (; n > 0n; n /= 58n) out = ALPHABET[Number(n % 58n)] + out
  for (const b of bytes) { if (b) break; out = `1${out}` }
  return out
}

/** Proves who owns the wallet by signing a line of text. It moves nothing and costs nothing. */
export async function signIn(address: string, signMessage: (m: Uint8Array) => Promise<Uint8Array>): Promise<string> {
  const c = await ask<Challenge>({ do: 'challenge' })
  if (c.domain !== 'laso.finance' || c.uri !== 'https://laso.finance/auth' || /[\r\n]/.test([c.statement, c.nonce, c.issuedAt, c.expirationTime, c.version, ...(c.resources ?? [])].join('')))
    throw new PayError(`${LASO} sent something unexpected, so nothing was signed.`)
  const signature = base58(await signMessage(new TextEncoder().encode(signInText(c, address))))
  const { domain, uri, version, nonce, issuedAt, expirationTime, statement, resources } = c
  const proof = btoa(JSON.stringify({ domain, address, statement, uri, version, chainId: NETWORK, type: 'ed25519', nonce, issuedAt, expirationTime, resources, signature }))
  return (await ask<{ token: string }>({ do: 'signin', proof })).token
}

export const phoneOk = (v: string) => { const d = v.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, ''); return /^[2-9]\d{9}$/.test(d) ? d : null }
export const emailOk = (v: string) => (/^[^\s@]{1,64}@[^\s@.]+(\.[^\s@.]+)+$/.test(v.trim()) && v.length <= 200 ? v.trim() : null)
/** Laso only takes A to Z in names: no spaces, hyphens or accents. */
export const nameOk = (v: string) => (/^[A-Za-z]{1,40}$/.test(v.trim()) ? v.trim() : null)
