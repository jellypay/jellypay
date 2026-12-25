import { getAssociatedTokenAddressSync, TOKEN_2022_PROGRAM_ID, TOKEN_PROGRAM_ID } from '@solana/spl-token'
import { PublicKey } from '@solana/web3.js'
import { useCallback, useState } from 'react'
import { COVER_MAX, extOf, jobs, matches, proofText, type Draft, type Field, type Kind, type MarketCoin, type Reason } from './market-rules'
import { getToken } from './tokens'

export interface Listing { id: string; title: string; about: string; kind: Kind; price: number; seller: string; at: number; file: { ext: string; size: number } }
export type Status = 'live' | 'waiting' | 'hidden' | 'removed'
export interface Mine { id: string; title: string; price: number; status: Status }
export interface DeskItem extends Listing { status: Status; name: string; cover: string; url: string; reports: { why: Reason; by: string; at: number }[] }
export interface Desk { pass: string; items: DeskItem[]; blocked: string[]; used: number }
export interface MarketQuote { bought?: undefined; to: string; coin: MarketCoin; units: string; key: string; receipt: string; claim: string }

/** Something the market said no to, in words meant for the person. */
export class MarketError extends Error { constructor(message: string, readonly field?: Field | 'cover', readonly status = 0) { super(message) } }

async function ask<T>(url: string, init?: RequestInit): Promise<T> {
  let r: Response
  try { r = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) }) } catch { throw new MarketError('Couldn’t reach the market. Check your connection and try again.') }
  const body = await r.json().catch(() => null)
  if (!r.ok || !body) throw new MarketError(body?.error ?? 'The market didn’t answer. Try again in a moment.', body?.field, r.status)
  return body
}
const post = <T,>(job: string, body: object) => ask<T>('/api/market', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: job, ...body }) })

export const fetchListings = () => ask<{ items: Listing[] }>('/api/market').then((r) => r.items)
export const fetchMine = (seller: string) => ask<{ items: Mine[] }>(`/api/market?seller=${seller}`).then((r) => r.items)
export const coverUrl = (id: string) => `/api/market?cover=${id}`
export const listingLink = (id: string) => `${location.origin}/#market/${id}`

export type Sign = (message: Uint8Array) => Promise<Uint8Array>
export interface Signer { wallet: PublicKey; sign: Sign }
/** Asks the wallet to sign a sentence. It isn't a payment and costs nothing. */
async function prove(job: string, { wallet, sign }: Signer) {
  const at = Date.now(), address = wallet.toBase58()
  const raw = await sign(new TextEncoder().encode(proofText(job, address, at)))
  return { wallet: address, at, proof: btoa(String.fromCharCode(...raw)) }
}
const holdingOf = (wallet: PublicKey, coin: MarketCoin) => {
  const t = getToken(coin)
  return getAssociatedTokenAddressSync(new PublicKey(t.mint), wallet, true, t.program === 'token-2022' ? TOKEN_2022_PROGRAM_ID : TOKEN_PROGRAM_ID).toBase58()
}

export const getMarketQuote = (id: string, buyer: PublicKey, coin: MarketCoin, check: boolean) =>
  post<MarketQuote | { bought: true }>('quote', { id, buyer: buyer.toBase58(), coin, check })
export interface Opened { url: string; name: string }
export const claimFile = (o: { id: string; key: string; claim: string; signature?: string }) => post<Opened | { wait: true }>('open', o)
export const openAsWallet = async (id: string, who: Signer) => post<Opened>('open', { id, ...(await prove(jobs.open(id), who)) })
export const hideListing = async (id: string, who: Signer) => post('hide', { id, ...(await prove(jobs.hide(id), who)) })
export const reportListing = async (id: string, why: Reason, coin: MarketCoin, who: Signer) =>
  post('report', { id, why, holding: holdingOf(who.wallet, coin), ...(await prove(jobs.report(id, why), who)) })
export const openDesk = async (who: Signer) => post<Desk>('desk', await prove(jobs.desk(), who))
export const reloadDesk = (wallet: string, pass: string) => post<Desk>('desk', { wallet, pass })
export const decide = (id: string, move: 'approve' | 'remove' | 'block' | 'keep', wallet: string, pass: string) => post('decide', { id, move, wallet, pass })

export async function sendListing(item: Draft, file: File, cover: Blob, who: Signer, step: (s: string) => void) {
  step('Approve in your wallet…')
  const proof = await prove(jobs.list(item), who)
  step('Checking…')
  const pic = btoa(Array.from(new Uint8Array(await cover.arrayBuffer()), (b) => String.fromCharCode(b)).join(''))
  const { id, upload, ticket } = await post<{ id: string; upload: string; ticket: string }>('list', { item, cover: pic, holding: holdingOf(who.wallet, 'jellypay'), ...proof })
  step('Uploading…')
  const sent = await fetch(upload, { method: 'PUT', body: file }).catch(() => null)
  if (!sent?.ok) throw new MarketError('The upload was cut off. Try again.')
  step('Finishing…')
  return post<{ id: string; status: Status }>('publish', { id, ticket })
}

/** Reads the start of the file, so a wrong one is caught before anything is signed or sent. */
export async function fileFits(file: File) {
  const ext = extOf(file.name)
  return !!ext && matches(ext, new Uint8Array(await file.slice(0, 16).arrayBuffer()))
}

/** A square picture small enough for the shelf. Drawing it again also drops hidden details like where a photo was taken. */
export async function makeCover(file: File): Promise<Blob> {
  const img = await createImageBitmap(file).catch(() => { throw new MarketError('That picture didn’t open. Use a PNG, JPG or WEBP.', 'cover') })
  const side = Math.min(img.width, img.height), size = Math.min(1000, side)
  const canvas = Object.assign(document.createElement('canvas'), { width: size, height: size }), pen = canvas.getContext('2d')!
  pen.fillStyle = '#fff'
  pen.fillRect(0, 0, size, size)
  pen.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size)
  for (const q of [0.86, 0.72, 0.55, 0.4]) {
    const out = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', q))
    if (out && out.size <= COVER_MAX) return out
  }
  throw new MarketError('That picture is too detailed to shrink. Try a simpler one.', 'cover')
}

export const showSize = (n: number) => (n < 1e6 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} MB`)

/** A file bought in this browser. The claim opens it without asking the wallet again. */
export interface Purchase { id: string; title: string; key: string; claim: string; signature?: string; buyer: string; at: number; open?: boolean }
const KEY = 'jellypay.files.v1'
const load = (): Purchase[] => { try { const v = JSON.parse(localStorage.getItem(KEY) ?? '[]'); return Array.isArray(v) ? v : [] } catch { return [] } }
export function usePurchases() {
  const [files, set] = useState(load)
  const change = useCallback((f: (all: Purchase[]) => Purchase[]) => set((old) => {
    const next = f(old).slice(0, 200)
    try { localStorage.setItem(KEY, JSON.stringify(next)) } catch { /* Private mode: keep it for this visit. */ }
    return next
  }), [])
  return { files, change }
}
